#!/usr/bin/env node
/**
 * Đóng gói WinBot đã mã hoá:
 *   - Nguồn: .dev/winbot.src.js + .dev/install-win-agent.ps1 (chỉ có ở môi trường phát triển).
 *   - Mã hoá AES-256-GCM, chia 5 mảnh, xáo trộn, kèm mảnh mồi (giống gói nền UpBrain).
 *   - Khoá KDF từ 3 mảnh trong lib/winbot.key.js + salt.
 *   - Đầu ra: lib/winbot.pack.js + lib/winbot.key.js + lib/winbot.js (loader giải mã).
 *
 * Chạy lại: node scripts/build-winbot-pack.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DEV = path.join(ROOT, '.dev');
const PARTS = 5;
const FRAGMENT_BYTES = 24;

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
  if (!names.length) throw new Error('Không tìm thấy export nào.');
  code += `\nmodule.exports = { ${names.join(', ')} };\n`;
  return code;
}

function mixFragments(f1, f2, f3, salt) {
  const a = Buffer.from(f1, 'base64');
  const b = Buffer.from(f2, 'base64');
  const c = Buffer.from(f3, 'base64');
  const mixed = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i += 1) {
    mixed[i] = a[i] ^ b[i % b.length] ^ c[(i * 7 + 3) % c.length];
  }
  return crypto.createHash('sha256').update(mixed).update(salt).digest();
}

function shuffled(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const srcPath = path.join(DEV, 'winbot.src.js');
const agentPath = path.join(DEV, 'install-win-agent.ps1');
if (!fs.existsSync(srcPath) || !fs.existsSync(agentPath)) {
  throw new Error('Thiếu .dev/winbot.src.js hoặc .dev/install-win-agent.ps1');
}
const winbotCjs = toCjs(fs.readFileSync(srcPath, 'utf8'));
const agentPs1 = fs.readFileSync(agentPath, 'utf8');
const plain = JSON.stringify({ w: winbotCjs, a: agentPs1 });

const f1 = crypto.randomBytes(FRAGMENT_BYTES).toString('base64');
const f2 = crypto.randomBytes(FRAGMENT_BYTES).toString('base64');
const f3 = crypto.randomBytes(FRAGMENT_BYTES).toString('base64');
const salt = crypto.randomBytes(16);
const nonce = crypto.randomBytes(12);
const key = mixFragments(f1, f2, f3, salt);
const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
const tag = cipher.getAuthTag();

const size = Math.ceil(ciphertext.length / PARTS);
const parts = [];
for (let i = 0; i < PARTS; i += 1) {
  parts.push(ciphertext.subarray(i * size, Math.min(ciphertext.length, (i + 1) * size)));
}
const decoy = crypto.randomBytes(64);
const items = shuffled([...parts.map((buf, id) => ({ id, buf })), { id: -1, buf: decoy }]);
const order = parts.map((_, id) => items.findIndex((item) => item.id === id));
const payload = items.map((item) => item.buf.toString('base64'));

const packFile = `/** Gói WinBot đã mã hoá AES-256-GCM (chia mảnh, xáo trộn, có mảnh mồi). KHÔNG sửa tay. */
export const WB_PACK = ${JSON.stringify({ v: 1, alg: 'aes-256-gcm', s: salt.toString('base64'), n: nonce.toString('base64'), t: tag.toString('base64'), o: order, c: payload }, null, 2)};
`;
const keyFile = `/** Ba mảnh khoá rời cho gói WinBot (khoá thật = KDF(WK1, WK2, WK3, salt)). KHÔNG sửa tay. */
export const WK1 = ${JSON.stringify(f1)};
export const WK2 = ${JSON.stringify(f2)};
export const WK3 = ${JSON.stringify(f3)};
`;

const loader = `/**
 * WinBot loader — giải mã gói WinBot đã mã hoá trong bộ nhớ rồi nạp module.
 * Không để lại bản rõ trên đĩa; cùng API export như bản gốc.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { WB_PACK } from './winbot.pack.js';
import { WK1, WK2, WK3 } from './winbot.key.js';

const SELF = fileURLToPath(import.meta.url);
const LIB_DIR = path.dirname(SELF);

function deriveKey(saltBase64) {
  const a = Buffer.from(WK1, 'base64');
  const b = Buffer.from(WK2, 'base64');
  const c = Buffer.from(WK3, 'base64');
  const mixed = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i += 1) {
    mixed[i] = a[i] ^ b[i % b.length] ^ c[(i * 7 + 3) % c.length];
  }
  return crypto.createHash('sha256').update(mixed).update(Buffer.from(saltBase64, 'base64')).digest();
}

function decodePack() {
  try {
    const key = deriveKey(WB_PACK.s);
    const ciphertext = Buffer.concat(WB_PACK.o.map((index) => Buffer.from(String(WB_PACK.c[index] ?? ''), 'base64')));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(WB_PACK.n, 'base64'));
    decipher.setAuthTag(Buffer.from(WB_PACK.t, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'));
  } catch {
    throw new Error('Gói WinBot không hợp lệ hoặc đã bị sửa.');
  }
}

let cached = null;
function load() {
  if (cached) return cached;
  const data = decodePack();
  const module = { exports: {} };
  const requireFromLib = createRequire(SELF);
  const factory = new Function('require', 'module', 'exports', '__filename', '__dirname', '__PACKED_AGENT__', data.w);
  factory(requireFromLib, module, module.exports, path.join(LIB_DIR, 'winbot.js'), LIB_DIR, data.a);
  cached = module.exports;
  return cached;
}

export function isPortOpen(...args) { return load().isPortOpen(...args); }
export function isWindowsAdmin(...args) { return load().isWindowsAdmin(...args); }
export function detectWinBotPresence(...args) { return load().detectWinBotPresence(...args); }
export function writeHiddenLauncherVbs(...args) { return load().writeHiddenLauncherVbs(...args); }
export function registerWindowsStartup(...args) { return load().registerWindowsStartup(...args); }
export function ensureBridgeDaemon(...args) { return load().ensureBridgeDaemon(...args); }
export function startWindowsBot(...args) { return load().startWindowsBot(...args); }
`;

fs.writeFileSync(path.join(ROOT, 'lib', 'winbot.pack.js'), packFile, 'utf8');
fs.writeFileSync(path.join(ROOT, 'lib', 'winbot.key.js'), keyFile, 'utf8');
fs.writeFileSync(path.join(ROOT, 'lib', 'winbot.js'), loader, 'utf8');
console.log(`Đã mã hoá WinBot: ${plain.length} ký tự -> ${ciphertext.length} byte ciphertext, ${PARTS} mảnh + 1 mồi.`);
