#!/usr/bin/env node
/** 本地 mock 模型服务：模拟平台 /chat/completions，用于自测 dsh.cjs */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.MOCK_PORT || 18765);
const KEY_EXPECTED = process.env.MOCK_KEY || 'test-secret-abc123';

let turn = 0;
const server = http.createServer((req, res) => {
  if (req.url !== '/chat/completions' || req.method !== 'POST') {
    res.writeHead(404); res.end('not found'); return;
  }
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const auth = req.headers.authorization || '';
    if (auth !== 'Bearer ' + KEY_EXPECTED) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'bad key' } }));
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    fs.appendFileSync(path.join(__dirname, '_mock_requests.log'),
      JSON.stringify({ turn, stream: body.stream, hasTools: !!body.tools, model: body.model }) + '\n');

    let message;
    if (turn === 0) {
      message = {
        role: 'assistant', content: '',
        tool_calls: [{
          id: 'call_1', type: 'function',
          function: {
            name: 'write_file',
            arguments: JSON.stringify({ path: 'answer.txt', content: '42', summary: '19 与 23 的求和结果' }),
          },
        }],
      };
    } else {
      message = { role: 'assistant', content: '19 与 23 的和是 42。' };
    }
    turn++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason: 'stop' }] }));
  });
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('mock server on http://127.0.0.1:' + PORT);
});
