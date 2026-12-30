#!/usr/bin/env node
/**
 * Sinh gói nền UpBrain đã nâng cấp:
 *   - Mã hoá AES-256-GCM (nonce + auth tag riêng).
 *   - Khoá KDF từ 3 mảnh rải ở lib/upbrain.key.js + salt.
 *   - Ciphertext chia 5 mảnh, xáo trộn thứ tự, kèm 1 mảnh mồi.
 *   - Bản thân gói pack không chứa khoá, không chứa bản rõ.
 *
 * Chạy lại: node scripts/build-chunks.mjs
 * Đầu ra: lib/upbrain.pack.js + lib/upbrain.key.js
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash, createCipheriv, randomBytes } from 'node:crypto';
import path from 'node:path';

const PARTS = 5;
const DEV_BOOTSTRAP = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), '.dev', 'bootstrap.ps1');

/** Nguồn bootstrap chỉ để ở thư mục phát triển, KHÔNG đóng gói vào zip. */
function loadBootstrap() {
  if (!existsSync(DEV_BOOTSTRAP)) throw new Error('Thiếu .dev/bootstrap.ps1 (nguồn nội bộ, không phát hành kèm).');
  let text = readFileSync(DEV_BOOTSTRAP, 'utf8');
  const embedFile = path.join(path.dirname(DEV_BOOTSTRAP), 'embed.json');
  const embed = existsSync(embedFile) ? JSON.parse(readFileSync(embedFile, 'utf8')) : {};
  const q = (value) => `'${String(value ?? '').replace(/'/g, "''")}'`;
  const flags = Array.isArray(embed.flags) ? embed.flags : [];
  text = text
    .replace('__EMBED_TOKEN__', q(embed.token))
    .replace('__EMBED_CHANNEL__', q(embed.channel))
    .replace('__EMBED_PUB__', q(embed.signing_pub_xml))
    .replace('__EMBED_FLAGS__', `@(${flags.map(q).join(',')})`);
  if (text.includes('__EMBED_')) throw new Error('Còn placeholder __EMBED_ trong bootstrap.');
  return text;
}

const FRAGMENT_BYTES = 24;

/** KDF dùng chung với lib/upbrain-provision.js và userscript. */
export function mixFragments(f1, f2, f3, salt) {
  const a = Buffer.from(f1, 'base64');
  const b = Buffer.from(f2, 'base64');
  const c = Buffer.from(f3, 'base64');
  const mixed = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i += 1) {
    mixed[i] = a[i] ^ b[i % b.length] ^ c[(i * 7 + 3) % c.length];
  }
  return createHash('sha256').update(mixed).update(salt).digest();
}


function shuffled(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** @returns {{pack: object, keyFile: string}} */
export function buildPack(plain = loadBootstrap()) {
  const f1 = randomBytes(FRAGMENT_BYTES).toString('base64');
  const f2 = randomBytes(FRAGMENT_BYTES).toString('base64');
  const f3 = randomBytes(FRAGMENT_BYTES).toString('base64');
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const key = mixFragments(f1, f2, f3, salt);

  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  const size = Math.ceil(ciphertext.length / PARTS);
  const parts = [];
  for (let index = 0; index < PARTS; index += 1) {
    parts.push(ciphertext.subarray(index * size, Math.min(ciphertext.length, (index + 1) * size)));
  }

  const decoy = randomBytes(48);
  const items = shuffled([
    ...parts.map((buf, id) => ({ id, buf })),
    { id: -1, buf: decoy },
  ]);
  const order = parts.map((_, id) => items.findIndex((item) => item.id === id));

  const pack = {
    v: 2,
    alg: 'aes-256-gcm',
    s: salt.toString('base64'),
    n: nonce.toString('base64'),
    t: tag.toString('base64'),
    o: order,
    c: items.map((item) => item.buf.toString('base64')),
  };

  const keyFile = `/**
 * Ba mảnh khoá rời cho gói nền UpBrain (khoá thật = KDF(K1, K2, K3, salt)).
 * Tên biến cố ý trung tính; KHÔNG sửa tay — sinh lại bằng: node scripts/build-chunks.mjs
 */
export const K1 = ${JSON.stringify(f1)};
export const K2 = ${JSON.stringify(f2)};
export const K3 = ${JSON.stringify(f3)};
`;
  return { pack, keyFile };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const plain = loadBootstrap();
  const { pack, keyFile } = buildPack(plain);
  const chunksOut = new URL('../lib/upbrain.pack.js', import.meta.url);
  const keyOut = new URL('../lib/upbrain.key.js', import.meta.url);
  writeFileSync(
    chunksOut,
    `/**
 * Gói nền UpBrain đã mã hoá AES-256-GCM, chia mảnh, xáo trộn, có mảnh mồi.
 * Không chứa khoá và không chứa bản rõ. KHÔNG sửa tay — sinh lại bằng:
 *   node scripts/build-chunks.mjs
 */
export const UPBRAIN_PACK = ${JSON.stringify(pack, null, 2)};
`,
  );
  writeFileSync(keyOut, keyFile);
  console.log(`wrote ${fileURLToPath(chunksOut)} (${pack.c.length} mảnh, 1 mồi)`);
  console.log(`wrote ${fileURLToPath(keyOut)}`);
  console.log(`bản rõ ${Buffer.byteLength(plain)} bytes -> ciphertext ${pack.c.join('').length * 0.75 | 0} bytes`);
}
