#!/usr/bin/env node
/** 本地带认证的 HTTP 代理，用于验证 dsh 是否真的走代理（CONNECT 隧道） */
'use strict';
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PROXY_PORT || 18766);
const USER = 'hbuser';
const PASS = 'hbpass';

const server = http.createServer((req, res) => {
  // 非 CONNECT 请求（普通 http 目标）：这里仅测试 CONNECT，直接拒绝
  res.writeHead(400); res.end('proxy expects CONNECT');
});

server.on('connect', (req, clientSocket, head) => {
  const auth = req.headers['proxy-authorization'] || '';
  const expected = 'Basic ' + Buffer.from(USER + ':' + PASS).toString('base64');
  if (auth !== expected) {
    clientSocket.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
    clientSocket.destroy();
    return;
  }
  fs.appendFileSync(path.join(__dirname, '_proxy_connects.log'),
    JSON.stringify({ path: req.url, time: Date.now() }) + '\n');

  const [host, port] = req.url.split(':');
  const serverSocket = net.connect(Number(port), host, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) serverSocket.write(head);
    serverSocket.pipe(clientSocket);
    clientSocket.pipe(serverSocket);
  });
  serverSocket.on('error', () => clientSocket.destroy());
  clientSocket.on('error', () => serverSocket.destroy());
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('mock proxy on http://127.0.0.1:' + PORT);
});
