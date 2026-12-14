#!/usr/bin/env node
// 模拟真实网站：响应后保持 keep-alive 连接不关闭（这是本地普通 mock 没覆盖、但真实环境会触发的场景）
'use strict';
const http = require('http');
const PORT = Number(process.env.KEEP_PORT || 18820);
const body = JSON.stringify({
  choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'tool_calls' }],
});
// 搜索结果也用它：返回一段带关键词的文本
const searchText = '[来源: Bing]\n\n1. 喝大水练薄肌睡大觉 出处\n   URL: https://example.org/x\n   摘要: 该观点由陈柏龄提出，台湾师范大学硕士。';

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/chat/completions')) {
    let raw = '';
    req.on('data', c => raw += c);
    req.on('end', () => {
      let turn = 0;
      try {
        const obj = JSON.parse(raw);
        turn = (obj.messages || []).filter(m => m.role === 'tool').length;
      } catch (_) {}
      let message;
      if (turn === 0) {
        message = { role: 'assistant', content: '', tool_calls: [{
          id: 'call_1', type: 'function', function: {
            name: 'web_search',
            arguments: JSON.stringify({ query: '喝大水 练薄肌 睡大觉 出处' }),
          },
        }] };
      } else {
        message = { role: 'assistant', content: '硕士，陈柏龄提出，台湾师范大学运动科学硕士。' };
      }
      const payload = JSON.stringify({ choices: [{ index: 0, message, finish_reason: turn === 0 ? 'tool_calls' : 'stop' }] });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
      res.write(payload);
      // 故意不 res.end()，保持连接，模拟 keep-alive 挂起
    });
  } else if (req.url.startsWith('/search')) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(searchText) });
    res.write(searchText);
    // 同样不 end
  } else {
    res.writeHead(404); res.end();
  }
});
server.on('connection', s => s.setTimeout(60000));
server.listen(PORT, () => process.stderr.write(`[keepalive mock] listening on ${PORT}\n`));
