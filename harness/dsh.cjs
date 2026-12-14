#!/usr/bin/env node
/**
 * Harness Bench Headless Agent —— 零外部依赖（只用 Node 内置模块）。
 *
 * 调用协议（Runner 固定传 6 个参数）：
 *   dsh --baseurl <模型地址> --key <临时凭据> prompt "<完整提示词>"
 *
 * 设计要点：
 *  1. 不要求额外脚本路径 / 模型名 —— 直接 node dsh.cjs 即可运行。
 *  2. 请求必须走 HTTP_PROXY / HTTPS_PROXY（Node 原生 fetch 默认不走），
 *     这里手写 CONNECT 隧道 + TLS，并加载 Runner 注入的临时 CA。
 *  3. 凭据只放进 Authorization 头；日志、输出、轨迹中全部脱敏。
 *  4. 支持 write_file / read_file 工具，能产出文件并写 .jsonl 轨迹。
 *  5. stdout 只输出一组 <hb_result> ... </hb_result>，内含一个 JSON 对象。
 *  6. 失败写 stderr 并以非零码退出。
 */
'use strict';

const http = require('http');
const https = require('https');
const tls = require('tls');
const fs = require('fs');
const path = require('path');

const MAX_TURNS = 8;
let KEY = '';

/* ----------------------------- 工具函数 ----------------------------- */

function scrub(value) {
  if (!KEY) return value;
  return String(value).split(KEY).join('[REDACTED]');
}
function log(...parts) {
  process.stderr.write('[dsh] ' + scrub(parts.join(' ')) + '\n');
}
function fail(msg) {
  process.stderr.write('[dsh][ERROR] ' + scrub(String(msg)) + '\n');
  process.exitCode = 1;
}

function parseArgs(argv) {
  const baseIdx = argv.indexOf('--baseurl');
  const keyIdx = argv.indexOf('--key');
  const promptIdx = argv.indexOf('prompt');
  if (baseIdx < 0 || keyIdx < 0 || promptIdx < 0) {
    throw new Error('参数缺失，需包含 --baseurl <url> --key <key> prompt "<提示词>"');
  }
  const baseurl = argv[baseIdx + 1];
  const key = argv[keyIdx + 1];
  if (!baseurl || !key) throw new Error('--baseurl / --key 的值不能为空');
  // prompt 后固定只接一个字符串；若被 shell 拆成多段则用空格拼回兜底
  let prompt = argv[promptIdx + 1];
  for (let i = promptIdx + 2; i < argv.length; i++) prompt += ' ' + argv[i];
  if (typeof prompt !== 'string' || prompt.length === 0) throw new Error('prompt 不能为空');
  return { baseurl, key, prompt };
}

/** 读取 Runner 注入的临时 CA（兼容多种常见环境变量名） */
function buildCaPem() {
  const names = ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE'];
  const pems = [];
  for (const n of names) {
    const p = process.env[n];
    if (p && fs.existsSync(p)) {
      try { pems.push(fs.readFileSync(p, 'utf8')); } catch (_) { /* ignore */ }
    }
  }
  if (!pems.length) return undefined; // 用 Node 默认根证书
  return [...tls.rootCertificates, ...pems].join('\n');
}

function noProxyMatch(host) {
  const raw = process.env.NO_PROXY || process.env.no_proxy || '';
  if (!raw) return false;
  const h = host.toLowerCase();
  return raw.split(',').map(s => s.trim().toLowerCase()).some(entry => {
    if (!entry) return false;
    if (entry === '*') return true;
    const bare = entry.replace(/^\./, '');
    return h === bare || h.endsWith('.' + bare);
  });
}

function decodeChunked(text) {
  let out = '';
  let rest = text;
  while (rest.length) {
    const nl = rest.indexOf('\r\n');
    if (nl < 0) break;
    const size = parseInt(rest.slice(0, nl).split(';')[0], 16);
    if (Number.isNaN(size) || size === 0) break;
    out += rest.slice(nl + 2, nl + 2 + size);
    rest = rest.slice(nl + 2 + size + 2);
  }
  return out;
}

function collect(stream, resolve, reject) {
  const chunks = [];
  stream.on('data', c => chunks.push(c));
  stream.on('error', reject);
  stream.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const idx = raw.indexOf('\r\n\r\n');
    if (idx < 0) return reject(new Error('HTTP 响应格式异常: ' + raw.slice(0, 160)));
    const head = raw.slice(0, idx);
    let body = raw.slice(idx + 4);
    if (/transfer-encoding:\s*chunked/i.test(head)) body = decodeChunked(body);
    const m = head.match(/\s(\d{3})/);
    resolve({ status: m ? Number(m[1]) : 0, body });
  });
}

/** 经 HTTP(S) 代理：CONNECT 隧道 -> 可选 TLS -> 发送 POST */
function viaProxy(proxyStr, targetHost, targetPort, isHttps, endpoint, payload, ca) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = new URL(proxyStr); } catch (e) { return reject(new Error('代理地址解析失败: ' + e.message)); }
    const headers = {};
    if (p.username || p.password) {
      const cred = decodeURIComponent(p.username) + ':' + decodeURIComponent(p.password);
      headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(cred).toString('base64');
    }
    const req = http.request({
      host: p.hostname,
      port: Number(p.port) || 80,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
    });
    const timer = setTimeout(() => req.destroy(new Error('代理连接超时')), 30000);
    req.on('connect', (res, socket) => {
      clearTimeout(timer);
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error('代理 CONNECT 失败，状态 ' + res.statusCode));
      }
      let transport = socket;
      const send = () => {
        const reqHeaders = {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + KEY,
          'Content-Length': String(payload.length),
          'Host': targetHost + (targetPort !== (isHttps ? 443 : 80) ? ':' + targetPort : ''),
          'Connection': 'close',
        };
        let raw = `POST ${endpoint.pathname}${endpoint.search} HTTP/1.1\r\n`;
        for (const k of Object.keys(reqHeaders)) raw += `${k}: ${reqHeaders[k]}\r\n`;
        transport.write(raw + '\r\n');
        transport.write(payload);
        collect(transport, resolve, reject);
      };
      if (isHttps) {
        transport = tls.connect({ socket, servername: targetHost, ca }, () => send());
        transport.on('error', reject);
      } else {
        send();
      }
    });
    req.on('error', reject);
    req.end();
  });
}

/** 直连（本地自测 / 无代理场景） */
function direct(targetHost, targetPort, isHttps, endpoint, payload, ca) {
  return new Promise((resolve, reject) => {
    const headers = {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + KEY,
      'Content-Length': String(payload.length),
    };
    const opts = {
      host: targetHost,
      port: targetPort,
      method: 'POST',
      path: endpoint.pathname + endpoint.search,
      headers,
      ...(isHttps ? { ca } : {}),
    };
    const mod = isHttps ? https : http;
    const req = mod.request(opts, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.setTimeout(120000, () => req.destroy(new Error('模型请求超时')));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

/** 向 <baseurl>/chat/completions 发一次非流式 POST */
async function postChat(baseurl, body) {
  const endpoint = new URL(baseurl.replace(/\/$/, '') + '/chat/completions');
  const targetHost = endpoint.hostname;
  const isHttps = endpoint.protocol === 'https:';
  const targetPort = Number(endpoint.port) || (isHttps ? 443 : 80);
  const ca = buildCaPem();
  const payload = Buffer.from(JSON.stringify(body), 'utf8');

  const proxyStr = isHttps
    ? (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy)
    : (process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy);

  const via = proxyStr && !noProxyMatch(targetHost);
  log('请求模型:', endpoint.host, via ? '(经代理)' : '(直连)');
  const resp = via
    ? await viaProxy(proxyStr, targetHost, targetPort, isHttps, endpoint, payload, ca)
    : await direct(targetHost, targetPort, isHttps, endpoint, payload, ca);

  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`模型服务返回 ${resp.status}: ${resp.body.slice(0, 300)}`);
  }
  let data;
  try { data = JSON.parse(resp.body); }
  catch (e) {
    // 保险：从响应里提取第一个完整的 JSON 对象（忽略前后空白/多余字符）
    const start = resp.body.indexOf('{');
    const end = resp.body.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { data = JSON.parse(resp.body.slice(start, end + 1)); } catch (_) { /* fallthrough */ }
    }
    if (!data) throw new Error('模型响应不是合法 JSON: ' + resp.body.slice(0, 200));
  }
  const message = data.choices && data.choices[0] && data.choices[0].message;
  if (!message) throw new Error('模型响应缺少 choices[0].message');
  return message;
}

/* ----------------------------- 工具定义 ----------------------------- */

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '在启动目录下写入一个产物文件。需要提交文件时必须调用此工具。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对启动目录的文件路径，如 answer.txt 或 reports/result.txt' },
          content: { type: 'string', description: '要写入文件的完整文本内容' },
          summary: { type: 'string', description: '一句话中文简介，用于 outputs.content，例如“发票汇总，共 10 条”' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取启动目录下的一个文本文件。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '相对启动目录的文件路径' } },
        required: ['path'],
      },
    },
  },
];

function execTool(name, args, outputs) {
  if (name === 'write_file') {
    const rel = String(args.path || '');
    if (!rel) return '错误：path 不能为空';
    const abs = path.isAbsolute(rel) ? rel : path.resolve(process.cwd(), rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, String(args.content ?? ''), 'utf8');
    const summary = String(args.summary || '').trim() || `已生成文件 ${rel}`;
    outputs.push({ path: rel, content: summary });
    log('已写入产物:', rel);
    return `写入成功：${rel}`;
  }
  if (name === 'read_file') {
    const rel = String(args.path || '');
    const abs = path.isAbsolute(rel) ? rel : path.resolve(process.cwd(), rel);
    if (!fs.existsSync(abs)) return `错误：文件不存在 ${rel}`;
    return fs.readFileSync(abs, 'utf8').slice(0, 20000);
  }
  return `错误：未知工具 ${name}`;
}

/* ----------------------------- 轨迹记录 ----------------------------- */

function createTracer(filePath) {
  const abs = path.resolve(filePath);
  let seq = 0;
  let lastTime = Date.now();
  const lines = [];
  return {
    path: abs,
    add(obj) {
      lastTime = Math.max(Date.now(), lastTime + 1);
      const rec = { seq: seq++, turn: 1, time: lastTime, ...obj };
      // 脱敏：轨迹里绝不出现凭据
      lines.push(JSON.stringify(scrubRec(rec)));
    },
    save() { fs.writeFileSync(abs, lines.join('\n') + '\n', 'utf8'); },
  };
}
function scrubRec(value) {
  if (typeof value === 'string') return scrub(value);
  if (Array.isArray(value)) return value.map(scrubRec);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = scrubRec(value[k]);
    return out;
  }
  return value;
}

/* ----------------------------- 主流程 ----------------------------- */

async function main() {
  const { baseurl, key, prompt } = parseArgs(process.argv.slice(2));
  KEY = key;
  log('启动，参数解析完成');

  // 多模态兼容：若 prompt 本身是 OpenAI content parts 的 JSON 数组，则原样作为数组传递
  let userContent = prompt;
  try {
    const parsed = JSON.parse(prompt);
    if (Array.isArray(parsed) && parsed.every(x => x && typeof x === 'object' && 'type' in x)) {
      userContent = parsed;
    }
  } catch (_) { /* 普通文本，按原样 */ }

  const messages = [
    {
      role: 'system',
      content:
        '你是一个严谨的答题助手。请仔细阅读题目，必要时使用提供的工具完成计算或生成文件。' +
        '需要提交文件时，必须调用 write_file 把内容写入磁盘，并在 summary 中给出简短中文说明。' +
        '完成所有步骤后，给出最终答案（简洁、明确）。',
    },
    { role: 'user', content: userContent },
  ];

  const outputs = [];
  const cwd = process.cwd();
  const tracer = createTracer(path.join(cwd, 'trace.jsonl'));
  tracer.add({ role: 'user', content: prompt });

  let finalAnswer = '';

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const body = {
      model: 'bench-agent', // 模型由平台网关指定，此处仅满足 OpenAI 格式必填项
      messages,
      stream: false,
      tools: TOOLS,
      tool_choice: 'auto',
    };
    const message = await postChat(baseurl, body);
    const content = typeof message.content === 'string' ? message.content : '';
    tracer.add({ role: 'assistant', content });

    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    if (calls.length) {
      messages.push({ role: 'assistant', content, tool_calls: calls });
      for (const call of calls) {
        const name = call.function && call.function.name;
        let parsedArgs = {};
        try { parsedArgs = JSON.parse(call.function.arguments || '{}'); } catch (_) { /* keep empty */ }
        log('调用工具:', name);
        const result = execTool(name, parsedArgs, outputs);
        tracer.add({ role: 'tool', name, arguments: parsedArgs, result: String(result).slice(0, 5000) });
        messages.push({ role: 'tool', tool_call_id: call.id, content: String(result) });
      }
      continue;
    }

    if (content.trim()) { finalAnswer = content; break; }
  }

  if (!finalAnswer.trim()) {
    finalAnswer = outputs.length
      ? `已完成，生成 ${outputs.length} 个文件。`
      : '已处理完成。';
    // 循环内最后一次 assistant 可能是空内容，补一条非空最终答复
    tracer.add({ role: 'assistant', content: finalAnswer });
  }
  tracer.save();

  const result = {
    answer: scrub(finalAnswer),
    outputs: outputs.map(o => ({ path: scrub(o.path), content: scrub(o.content) })),
    trace: tracer.path,
  };
  process.stdout.write('<hb_result>\n' + JSON.stringify(result, null, 2) + '\n</hb_result>\n');
  log('完成');
}

main().catch(err => {
  fail(err && err.message ? err.message : err);
});
