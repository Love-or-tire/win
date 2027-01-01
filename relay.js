#!/usr/bin/env node
/**
 * WinOps Discord relay — bọc giao thức gọi ra ngoài.
 * Agent chỉ gọi tới relay (miền/tên của bạn), relay đứng giữa và nói chuyện với Discord.
 * Nhờ đó luồng mạng ở máy đích chỉ thấy miền relay, KHÔNG thấy discord.com và KHÔNG mang bot token.
 *
 * Chạy:  DISCORD_BOT_TOKEN='<token>' [RELAY_KEY='<khoá>'] node relay.js [port] [host]
 *   port mặc định 17881, host mặc định 0.0.0.0.
 * Cấu hình agent: relay_url = https://<miền-của-bạn>:17881   (relay_key nếu đặt RELAY_KEY)
 */
const http = require('node:http');
const https = require('node:https');

const PORT = Number(process.argv[2] || process.env.RELAY_PORT || 17881);
const HOST = process.argv[3] || process.env.RELAY_HOST || '0.0.0.0';
const DISCORD_API = (process.env.DISCORD_API || 'https://discord.com').replace(/\/$/, '');
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN || process.env.WINOPS_DISCORD_TOKEN || '';
const RELAY_KEY = process.env.RELAY_KEY || '';
const UA = 'DiscordBot (https://discord.com, 1.0)';

if (!BOT_TOKEN) {
  console.error('Thiếu DISCORD_BOT_TOKEN.');
  process.exit(1);
}

function forward(pathname, method, headers, body) {
  const target = new URL(DISCORD_API + pathname);
  return new Promise((resolve) => {
    const fwd = {
      host: target.host,
      path: target.pathname + target.search,
      method,
      headers: {
        'Authorization': 'Bot ' + BOT_TOKEN,
        'User-Agent': UA,
      },
    };
    if (body) {
      fwd.headers['Content-Type'] = headers['content-type'] || 'application/json';
      fwd.headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = https.request(fwd,
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', (e) => resolve({ status: 502, body: Buffer.from(String(e.message)) }));
    if (body) req.write(body);
    req.end();
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (RELAY_KEY && req.headers['x-relay-key'] !== RELAY_KEY) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'relay key sai' }));
    }
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/v10/')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'chỉ cho phép /api/v10/*' }));
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : null;
      console.log(`[relay] <- ${req.method} ${url.pathname}${url.search} (len=${body ? body.length : 0})`);
      const r = await forward(url.pathname + url.search, req.method || 'GET', req.headers, body);
      console.log(`[relay] -> ${r.status}`);
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(r.body);
    });
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: String(e && e.message || e) }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[relay] ${HOST}:${PORT} -> ${DISCORD_API} (relay_key=${RELAY_KEY ? 'on' : 'off'})`);
});
