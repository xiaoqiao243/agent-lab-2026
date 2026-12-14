#!/usr/bin/env node
/* 端到端自测：模拟平台模型网关 + 搜索引擎 + 网页抓取，验证 dsh 多轮检索链路 */
'use strict';
const http = require('http');
const url = require('url');
const PORT = Number(process.env.PORT || 18800);

const server = http.createServer((req, res) => {
  const u = url.parse(req.url, true);

  // 模拟搜索引擎（Jina）
  if (u.pathname === '/search') {
    const q = u.query.q || '';
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`标题1: ${q} 最早提出者 张三\n链接: https://example.org/p1\n摘要: 据考证该说法由张三于2022年提出\n\n标题2: ${q} 起源\n链接: https://example.org/p2\n摘要: 网络流行语溯源讨论`);
    return;
  }
  // 模拟网页抓取
  if (u.pathname === '/fetch') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html><body><h1>张三</h1><p>张三，本科毕业于北京大学，网络观点"喝大水练薄肌睡大觉"最早提出者。</p></body></html>');
    return;
  }
  // 模拟平台模型网关
  if (u.pathname === '/chat/completions') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      let message;
      let parsed = { messages: [] };
      try { parsed = JSON.parse(body || '{}'); } catch (_) { /* keep */ }
      // 无状态判断轮次：本进程 messages 里已有几个 tool 结果，就处于第几步
      const toolResults = (parsed.messages || []).filter(m => m.role === 'tool').length;
      const turn = toolResults; // 0=首次搜索, 1=抓取, >=2=作答
      if (turn === 0) {
        message = { role: 'assistant', content: '', tool_calls: [{
          id: 'call_search', type: 'function', function: {
            name: 'web_search',
            arguments: JSON.stringify({ query: '喝大水 练薄肌 睡大觉 提出者', count: 5 }),
          },
        }] };
      } else if (turn === 1) {
        message = { role: 'assistant', content: '搜索显示张三可能是提出者，抓取网页核实其学历。', tool_calls: [{
          id: 'call_fetch', type: 'function', function: {
            name: 'web_fetch',
            arguments: JSON.stringify({ url: 'https://example.org/p1' }),
          },
        }] };
      } else {
        message = { role: 'assistant', content: '该网络观点最早由张三提出，张三本科毕业于北京大学。' };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // 故意用 chunked（Node 默认），并含中文，验证字节级解码
      res.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason: 'stop' }] }));
    });
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('mock-full listening on ' + PORT);
});
