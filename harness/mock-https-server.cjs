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
    const longZh = '经过仔细观察图片中的骰子，逐一点数：第一排有三个骰子，第二排有两个骰子，' +
      '合计五个骰子。每个骰子的点数分别为一、二、三、四、五，总和为十五。' +
      '这是一段刻意加长的中文，用来验证 chunked 编码在 UTF-8 多字节下的解码是否正确，' +
      '确保 JSON 不会因为按字节数切字符串而被截断，从而避免 resp.body 不是合法 JSON 的错误。';
    const message = turn === 0
      ? { role: 'assistant', content: '',
          tool_calls: [{ id: 'call_1', type: 'function', function: {
            name: 'write_file',
            arguments: JSON.stringify({ path: 'answer.txt', content: '42', summary: '19 与 23 的求和结果' }) } }] }
      : { role: 'assistant', content: longZh };
    turn++;
    // 强制 chunked 编码：不设 Content-Length，分段写入，复现平台网关行为
    const payload = JSON.stringify({ choices: [{ index: 0, message, finish_reason: 'stop' }] });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' });
    res.write(payload.slice(0, 60));
    res.write(payload.slice(60, 130));
    res.end(payload.slice(130));
  });
});
server.listen(PORT, '127.0.0.1', () => console.log('https mock on ' + PORT));
