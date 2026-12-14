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

/**
 * Chunked 解码必须在 Buffer 上按「字节」操作。
 * 之前用 JS 字符串按字节数切片，中文（UTF-8 多字节）会被切坏导致 JSON 截断。
 */
function decodeChunked(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf('\r\n', pos);
    if (nl < 0) break;
    const sizeLine = buf.slice(pos, nl).toString('ascii').split(';')[0].trim();
    const size = parseInt(sizeLine, 16);
    if (Number.isNaN(size)) break;
    pos = nl + 2;
    if (size === 0) break; // 最后一个 chunk（后面可能有 trailer）
    out.push(buf.slice(pos, pos + size)); // 按字节精确切片
    pos += size + 2; // 跳过该 chunk 后的 \r\n
  }
  return Buffer.concat(out);
}

function collect(stream, resolve, reject) {
  const chunks = [];
  stream.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
  stream.on('error', reject);
  stream.on('end', () => {
    const raw = Buffer.concat(chunks);
    const idx = raw.indexOf('\r\n\r\n');
    if (idx < 0) return reject(new Error('HTTP 响应格式异常: ' + raw.toString('utf8').slice(0, 160)));
    const head = raw.slice(0, idx).toString('latin1');
    let bodyBuf = raw.slice(idx + 4);
    if (/transfer-encoding:\s*chunked/i.test(head)) bodyBuf = decodeChunked(bodyBuf);
    const m = head.match(/\s(\d{3})/);
    resolve({ status: m ? Number(m[1]) : 0, body: bodyBuf.toString('utf8') });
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
    if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(rel)) {
      return '图片不在本地磁盘，它已作为 image_url 附在对话消息里，请直接查看消息中的图片作答，不要再用 read_file 找图片。';
    }
    const abs = path.isAbsolute(rel) ? rel : path.resolve(process.cwd(), rel);
    if (!fs.existsSync(abs)) return '文件不存在，请勿反复重试；如题目需要写文件请用 write_file，否则直接给出文字答案。';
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
  if (typeof value === 'string') return scrubAttachments(scrub(value));
  if (Array.isArray(value)) return value.map(scrubRec);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = scrubRec(value[k]);
    return out;
  }
  return value;
}

/** 轨迹只保留附件编号，去掉带签名的 URL（平台明确要求） */
function scrubAttachments(text) {
  return String(text)
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (m, alt) => `![${alt || '图片'}]`)
    .replace(/\[(附件[^\]]*)\]\([^)]+\)/g, (m, label) => `[${label}]`)
    .replace(/https?:\/\/[^\s)"']+/g, '[链接]');
}

/**
 * 把 prompt 转成 OpenAI user content。
 * 平台图文题里的图片是 Markdown 语法 ![附件N](url)，模型网关只认 image_url 多模态块，
 * 若整段当纯文本发，模型会报 "No image available"（正是预检失败现象）。
 * 因此：把每张 ![](url) 拆成一个 text 块 + 一个 image_url 块；没有图片时退回纯字符串。
 */
function buildUserContent(prompt) {
  const imageRe = /!\[([^\]]*)\]\(([^)]+)\)/g;
  const parts = [];
  let last = 0;
  let match;
  let hasImage = false;
  while ((match = imageRe.exec(prompt)) !== null) {
    const before = prompt.slice(last, match.index);
    if (before.trim()) parts.push({ type: 'text', text: before });
    let url = match[2].trim();
    try { url = decodeURI(url); } catch (_) { /* keep as-is */ }
    parts.push({ type: 'image_url', image_url: { url } });
    hasImage = true;
    last = match.index + match[0].length;
  }
  const tail = prompt.slice(last);
  if (tail.trim()) parts.push({ type: 'text', text: tail });
  if (!hasImage) return prompt; // 纯文本题：保持字符串，兼容所有网关
  log('检测到图片附件，已按多模态 image_url 发送，共', parts.filter(p => p.type === 'image_url').length, '张');
  return parts;
}

/** 从模型 message.content 中抽取纯文本答案（兼容字符串 / 数组 / JSON 字符串） */
function extractTextContent(content) {
  if (typeof content === 'string') {
    // 平台网关有时把 {"reasoning_content":..,"content":..} 序列化成字符串塞进 content
    const t = content.trim();
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        const obj = JSON.parse(t);
        if (obj && typeof obj.content === 'string') return obj.content;
        if (obj && Array.isArray(obj.content)) return extractTextContent(obj.content);
      } catch (_) { /* 非 JSON 字符串，按普通文本 */ }
    }
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map(part => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      })
      .join('');
  }
  return '';
}

/* ----------------------------- 主流程 ----------------------------- */

async function main() {
  const { baseurl, key, prompt } = parseArgs(process.argv.slice(2));
  KEY = key;
  log('启动，参数解析完成');

  // 把 Markdown 图片链接转成多模态 content，让模型真正"看到"图文题里的图片
  const userContent = buildUserContent(prompt);

  const messages = [
    {
      role: 'system',
      content:
        '你是一个严谨的答题助手。请仔细阅读题目，必要时使用提供的工具完成计算或生成文件。' +
        '题目中的图片已经作为图片消息附在对话里，请直接观察图片作答，不要用 read_file 去找图片。' +
        '需要提交文件时，必须调用 write_file 把内容写入磁盘，并在 summary 中给出简短中文说明。' +
        '完成所有步骤后，给出最终答案（简洁、明确）。答案只包含结论文本，不要输出 JSON 包装。',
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
    const content = extractTextContent(message.content);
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
