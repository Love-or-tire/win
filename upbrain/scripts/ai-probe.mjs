#!/usr/bin/env node
/**
 * Thăm dò: "đưa cho AI thì nó có đọc / dịch được mã làm rối không?"
 *
 * Mô phỏng 2 kiểu người đọc:
 *   A. Chỉ cầm lib/upbrain.pack.js (file gói bị lộ lẻ, không có khoá, không có decoder).
 *   B. Cầm cả gói nguồn (có lib/upbrain.key.js, lib/upbrain-provision.js).
 *
 * Chỉ dùng dữ liệu có trong gói, không gọi mạng, không ghi file.
 */
import fs from 'node:fs';
import { UPBRAIN_PACK } from '../lib/upbrain.pack.js';
import { decodeUpbrainPayload } from '../lib/upbrain-provision.js';

const chunksSource = fs.readFileSync(new URL('../lib/upbrain.pack.js', import.meta.url), 'utf8');

const suspicious = [...chunksSource.matchAll(/(?:Invoke|powershell|https?:\/\/)/gi)].map(
  (match) => match[0],
);
console.log(`A. Chỉ có file gói: chuỗi lệnh/URL đọc được = ${suspicious.length}`);

let readable = 0;
for (const part of UPBRAIN_PACK.c) {
  const text = Buffer.from(part, 'base64').toString('utf8').replace(/[^\x20-\x7e\n]/g, '');
  if (/Invoke|powershell|https?:/i.test(text)) readable += 1;
}
console.log(`   giải base64 thuần: mảnh đọc được = ${readable}/${UPBRAIN_PACK.c.length}`);

let xorHits = 0;
for (const part of UPBRAIN_PACK.c) {
  const raw = Buffer.from(part, 'base64');
  for (let key = 0; key < 256; key += 1) {
    const candidate = Buffer.from(raw.map((byte) => byte ^ key));
    if (/Invoke|powershell/i.test(candidate.toString('latin1'))) xorHits += 1;
  }
}
console.log(`   quét XOR 256 khoá: trúng = ${xorHits}`);

const opaque = suspicious.length === 0 && readable === 0 && xorHits === 0;
console.log(`   => ${opaque ? 'KHÔNG đọc được nếu chỉ cầm file gói.' : 'CÓ đọc được.'}`);

try {
  const script = decodeUpbrainPayload();
  console.log(`B. Cầm cả gói: giải mã được ${script.length} ký tự.`);
  console.log('   => AI có toàn bộ mã nguồn thì GIẢI MÃ ĐƯỢC (khoá và decoder nằm trong gói).');
} catch (error) {
  console.log(`B. Cầm cả gói nhưng không giải mã được: ${error.message}`);
}

console.log(`
Kết luận:
- Làm rối chỉ nâng chi phí đọc hiểu, không phải mật mã bí mật.
- File gói lẻ (chunks) vô dụng nếu thiếu lib/upbrain.key.js.
- Ai có cả thư mục gói thì luôn giải mã được; muốn giấu thật phải giữ khoá ngoài gói (server/máy đích).`);
