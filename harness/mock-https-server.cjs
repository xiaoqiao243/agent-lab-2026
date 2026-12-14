#!/usr/bin/env node
/** 本地 HTTPS mock 模型服务（自签名），用于验证 CONNECT 隧道 + 临时 CA */
'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.MOCK_PORT || 18767);
const KEY_EXPECTED = process.env.MOCK_KEY || 'test-secret-abc123';
const key = fs.readFileSync(path.join(__dirname, 'test-key.cjs').replace('test-key.cjs', 'test-key.pem'));
const cert = fs.readFileSync(path.join(__dirname, 'test-cert.pem'));

let turn = 0;
const server = https.createServer({ key, cert }, (req, res) => {
  if (req.url !== '/chat/completions') { res.writeHead(404); res.end('nf'); return; }
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    if ((req.headers.authorization || '') !== 'Bearer ' + KEY_EXPECTED) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'bad key' } })); return;
    }
    const message = turn === 0
      ? { role: 'assistant', content: '',
          tool_calls: [{ id: 'call_1', type: 'function', function: {
            name: 'write_file',
            arguments: JSON.stringify({ path: 'answer.txt', content: '42', summary: '19 与 23 的求和结果' }) } }] }
      : { role: 'assistant', content: '19 与 23 的和是 42。' };
    turn++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason: 'stop' }] }));
  });
});
server.listen(PORT, '127.0.0.1', () => console.log('https mock on ' + PORT));
