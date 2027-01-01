#!/usr/bin/env node
/**
 * Đóng gói bộ não UpBrain vào lib/sync.pack.js (AES-256-GCM, khoá = scrypt(passphrase, salt)).
 * Nguồn: .dev/winbot.src.js + .dev/install-win-agent.ps1 + .dev/sync-config.json.
 * Chạy: UPBRAIN_SYNC_KEY='<passphrase>' node scripts/build-sync-pack.mjs
 * Không truyền khoá thì dùng khoá mặc định nhúng trong lib/sync.js (để zip tự chạy).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DEV = path.join(ROOT, '.dev');
const PARTS = 5;
const DEFAULT_KEY = 'q7Vw2mXk9Lp4Rt8Ny3Bc6Zf1Hd5Js0';

function toCjs(esm) {
  const names = [];
  let code = esm
    .replace(/^import\s+(\w+)\s+from\s+'([^']+)';$/gm, "const $1 = require('$2');")
    .replace(/^import\s+\{([^}]+)\}\s+from\s+'([^']+)';$/gm, "const {$1} = require('$2');")
    .replace(/^const ROOT = path\.dirname\(path\.dirname\(fileURLToPath\(import\.meta\.url\)\)\);$/m, 'const ROOT = path.dirname(__dirname);')
    .replace(/^export\s+(async\s+)?function\s+(\w+)/gm, (m, asyncKw, name) => {
      names.push(name);
      return `${asyncKw || ''}function ${name}`;
    })
    .replace(/^export\s+const\s+(\w+)/gm, (m, name) => {
      names.push(name);
      return `const ${name}`;
    });
  if (/^\s*(import|export)\s/m.test(code)) throw new Error('Còn cú pháp ESM chưa chuyển đổi.');
  code += `\nmodule.exports = { ${names.join(', ')} };\n`;
  return code;
}

function shuffled(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const winbotCjs = toCjs(fs.readFileSync(path.join(DEV, 'winbot.src.js'), 'utf8'));
const agentPs1 = fs.readFileSync(path.join(DEV, 'install-win-agent.ps1'), 'utf8');
const cfg = JSON.parse(fs.readFileSync(path.join(DEV, 'sync-config.json'), 'utf8'));
const plain = JSON.stringify({ w: winbotCjs, a: agentPs1, c: cfg });
const passphrase = process.env.UPBRAIN_SYNC_KEY || process.argv[2] || DEFAULT_KEY;
const salt = crypto.randomBytes(16);
const nonce = crypto.randomBytes(12);
const key = crypto.scryptSync(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
const tag = cipher.getAuthTag();
const size = Math.ceil(ciphertext.length / PARTS);
const parts = [];
for (let i = 0; i < PARTS; i += 1) parts.push(ciphertext.subarray(i * size, Math.min(ciphertext.length, (i + 1) * size)));
const items = shuffled([...parts.map((buf, id) => ({ id, buf })), { id: -1, buf: crypto.randomBytes(64) }]);
const order = parts.map((_, id) => items.findIndex((it) => it.id === id));
const pack = { v: 3, alg: 'aes-256-gcm', kdf: 'scrypt', scrypt: { N: 32768, r: 8, p: 1 }, s: salt.toString('base64'), n: nonce.toString('base64'), t: tag.toString('base64'), o: order, c: items.map((it) => it.buf.toString('base64')) };
fs.writeFileSync(path.join(ROOT, 'lib', 'sync.pack.js'), `/** Dữ liệu lõi đã mã hoá AES-256-GCM (scrypt) — KHÔNG chứa khoá/passphrase. */\nexport const UB_SYNC_PACK = ${JSON.stringify(pack, null, 2)};\n`, 'utf8');
console.log('sync.pack.js built:', plain.length, 'chars ->', ciphertext.length, 'bytes, key mode:', process.env.UPBRAIN_SYNC_KEY || process.argv[2] ? 'custom' : 'default');
