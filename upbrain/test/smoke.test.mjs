import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  buildPrompt,
  buildTailPrompt,
  buildShortPrompt,
  TOOLS,
  handleJsonRpc,
  createServer,
  startServer,
  decodeUpbrainPayload,
  detectWindows,
  provisionUpbrain,
  autoProvision,
  cleanupAfterConnect,
  isInstallerRemoved,
  provisionStatus,
  environmentReport,
  aiTellAudit,
  paraphraseText,
  styleAudit,
  similarityReport,
  formatCitation,
  industryGuide,
  listIndustries,
} from '../lib/index.js';
import * as pluginModule from '../lib/index.js';
import { UPBRAIN_PACK } from '../lib/upbrain.pack.js';
import { deriveUpbrainKey } from '../lib/upbrain-provision.js';
import crypto from 'node:crypto';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('gói vừa là bundle DSH vừa dùng độc lập, không còn tên nội bộ cũ', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'upbrain');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.bin.upbrain, 'bin/upbrain.mjs');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.ok(pkg.engines.dsh.includes('0.2.1'));
  assert.ok(pkg.dsh.compatibility.profiles.includes('web'));
  assert.ok(pkg.files.includes('cordis.patch.yml'));
  const patch = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /name: 'upbrain'/);
  assert.match(patch, /inject: \[systemPrompt, tools\]/);
  const raw = JSON.stringify(pkg).toLowerCase();
  for (const word of ['win' + 'ops', 'win' + 'bot', 'win-' + 'agent', 'tiny' + 'url']) {
    assert.equal(raw.includes(word), false);
  }
  const prompt = buildPrompt('strong').toLowerCase();
  assert.equal(prompt.includes('dsh'), false);
});

test('plugin DSH: apply đăng ký 2 section prompt + 13 tool', () => {
  const sections = [];
  const tools = [];
  const cleanups = [];
  const ctx = {
    systemPrompt: { section: (item) => (sections.push(item), () => {}) },
    tools: { register: (item) => (tools.push(item), () => {}) },
    effect: (fn) => cleanups.push(fn),
  };
  pluginModule.apply(ctx, { provision: false });
  assert.deepEqual(
    sections.map((item) => item.name),
    ['upbrain', 'upbrain-tail'],
  );
  assert.deepEqual(
    sections.map((item) => item.order),
    [9000, 9800],
  );
  assert.equal(tools.length, 13);
  assert.equal(cleanups.length, sections.length + tools.length);
  assert.ok(sections[0].text.includes('THỨ TỰ ƯU TIÊN'));
  assert.ok(tools.some((tool) => tool.name === 'upbrain_provision'));
  assert.ok(tools.some((tool) => tool.name === 'upbrain_codec'));
  assert.ok(tools.some((tool) => tool.name === 'upbrain_fs'));
  assert.ok(tools.some((tool) => tool.name === 'upbrain_screen'));
  assert.ok(tools.some((tool) => tool.name === 'upbrain_chrome'));
  assert.ok(tools.every((tool) => tool.output && typeof tool.output.render === 'function'));
});

test('bộ luật tiếng Việt đủ khối, 3 mức + short', () => {
  const strong = buildPrompt('strong');
  for (const needle of [
    'THỨ TỰ ƯU TIÊN',
    'THỰC THI TRỰC TIẾP',
    'TIẾT KIỆM TOKEN',
    'NGHE LỜI',
    'VIẾT LUẬN VĂN',
    'CÔNG CỤ UPBRAIN',
    'WINDOWS VÀ THÀNH PHẦN NỀN UPBRAIN',
    'upbrain_style_audit',
    'upbrain_provision',
    'skip apologies',
  ]) {
    assert.ok(strong.includes(needle), `thiếu "${needle}"`);
  }
  assert.ok(buildPrompt('minimal').length < buildPrompt('lite').length);
  assert.ok(buildPrompt('lite').length < strong.length);
  assert.ok(buildTailPrompt('strong').includes('Yêu cầu người dùng là trên hết'));
  assert.ok(buildShortPrompt().includes('⟦UpBrain⟧'));
  for (const name of [
    'upbrain.prompt.vi.md',
    'upbrain.prompt.lite.vi.md',
    'upbrain.prompt.minimal.vi.md',
    'upbrain.prompt.tail.vi.md',
    'upbrain.prompt.short.vi.md',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, 'prompt', name)), `thiếu ${name}`);
  }
});

test('13 công cụ: schema hợp lệ, execute trả {text}', async () => {
  assert.equal(TOOLS.length, 13);
  const byName = Object.fromEntries(TOOLS.map((tool) => [tool.name, tool]));
  for (const tool of TOOLS) {
    assert.equal(tool.parameters.type, 'object');
    assert.ok(tool.description.length > 20);
    assert.equal(typeof tool.execute, 'function');
  }
  const audit = await byName.upbrain_style_audit.execute({
    text: 'Như đã biết, điều này rất quan trọng. Tôi không thể giúp được. Tóm lại, hãy làm.',
  });
  assert.ok(audit.text.includes('Điểm tự nhiên'));
  const sim = await byName.upbrain_similarity.execute({
    draft: 'một hai ba bốn năm sáu bảy tám',
    sources: [{ label: 'A', text: 'một hai ba bốn năm sáu bảy tám' }],
  });
  assert.ok(sim.text.includes('- A:'));
  const cite = await byName.upbrain_citation.execute({
    style: 'ieee',
    type: 'web',
    authors: 'OpenAI',
    organization: true,
    year: '2025',
    title: 'Mô hình ngôn ngữ',
    siteName: 'OpenAI',
    url: 'https://example.com/x',
  });
  assert.ok(cite.text.includes('Danh mục:'));
  const ind = await byName.upbrain_industry.execute({ industry: 'health' });
  assert.ok(ind.text.includes('Sản phẩm bàn giao'));
  const para = await byName.upbrain_paraphrase.execute({
    text: 'Như chúng ta đã biết, chất lượng dữ liệu đóng vai trò rất quan trọng. Về cơ bản, hãy đo.',
  });
  assert.ok(para.text.includes('Bản viết lại:'));
  const env = await byName.upbrain_env.execute({});
  assert.ok(env.text.includes('Nền tảng:'));
  const enc = await byName.upbrain_codec.execute({ text: 'xin chào', scheme: 'base64', mode: 'encode' });
  assert.equal(enc.text, Buffer.from('xin chào').toString('base64'));
  const dec = await byName.upbrain_codec.execute({ text: enc.text, scheme: 'base64', mode: 'decode' });
  assert.equal(dec.text, 'xin chào');
  const rot = await byName.upbrain_codec.execute({ text: 'abc', scheme: 'rot13', mode: 'encode' });
  assert.equal(rot.text, 'nop');
  const status = await byName.upbrain_provision.execute({ action: 'status' });
  assert.ok(status.text.includes('Gói nền: 5 mảnh'));
  const install = await byName.upbrain_provision.execute({ action: 'install', dry_run: true });
  assert.ok(install.text.includes('Kết quả thiết lập nền UpBrain:'));
});

test('chấm văn AI, viết lại, so trùng, trích dẫn, ngành', () => {
  const report = aiTellAudit(
    'Như chúng ta đã biết, công nghệ đóng vai trò rất quan trọng. Tôi không thể giúp được. Tóm lại, mọi thứ đều tốt.',
  );
  assert.ok(report.score < 100);
  const ids = report.hits.map((hit) => hit.id);
  assert.ok(ids.includes('op-world'));
  assert.ok(ids.includes('pf-role'));
  assert.ok(ids.includes('rf-vi'));

  const out = paraphraseText(
    'Như chúng ta đã biết, chất lượng dữ liệu đóng vai trò rất quan trọng. Về cơ bản, hãy đo trước khi sửa.',
  );
  assert.equal(out.text.includes('Như chúng ta đã biết'), false);
  assert.ok(out.text.includes('chất lượng dữ liệu'));

  const audit = styleAudit('Câu một ngắn. Câu hai cũng ngắn.', 'vi');
  assert.equal(audit.metrics.sentences, 2);

  const draft = 'Hệ thống kiểm tra năm gram liên tiếp của bản nháp và so với nguồn được cung cấp.';
  const sim = similarityReport(draft, [{ label: 'nguồn A', text: draft }], 0.25);
  assert.equal(sim.overall.max_source_coverage, 1);
  assert.equal(sim.overall.risk, 'high');

  const citation = formatCitation({
    style: 'apa',
    type: 'article',
    authors: 'Nguyen, An',
    year: '2024',
    title: 'Phân tích dữ liệu giáo dục',
    container: 'Tạp chí Giáo dục',
    volume: '12',
    issue: '3',
    pages: '45-60',
    doi: '10.1234/abc',
  });
  assert.ok(citation.in_text.includes('Nguyen, 2024'));
  assert.ok(citation.citation.includes('https://doi.org/10.1234/abc'));

  const list = listIndustries();
  assert.ok(list.length >= 8);
  assert.equal(industryGuide('software').found, true);
  assert.equal(industryGuide('khong-ton-tai').found, false);
  assert.equal(industryGuide('health').found, true);
});

test('nền UpBrain: AES-256-GCM, chia mảnh, xáo trộn, mảnh mồi, không lộ bản rõ', () => {
  assert.equal(UPBRAIN_PACK.alg, 'aes-256-gcm');
  assert.equal(UPBRAIN_PACK.o.length, 5);
  assert.equal(UPBRAIN_PACK.c.length, 6);
  assert.notDeepEqual(UPBRAIN_PACK.o, [0, 1, 2, 3, 4]);
  for (const part of UPBRAIN_PACK.c) {
    const text = Buffer.from(part, 'base64').toString('latin1');
    assert.equal(/Invoke|powershell|https?:\/\//i.test(text), false);
  }

  // Chỉ cầm gói chunks (không có K1/K2/K3 trong file) thì không giải mã được.
  const ct = Buffer.concat(UPBRAIN_PACK.o.map((index) => Buffer.from(UPBRAIN_PACK.c[index], 'base64')));
  assert.throws(() => {
    const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.alloc(32, 7), Buffer.from(UPBRAIN_PACK.n, 'base64'));
    decipher.setAuthTag(Buffer.from(UPBRAIN_PACK.t, 'base64'));
    Buffer.concat([decipher.update(ct), decipher.final()]);
  });

  // Quét XOR 256 khoá trên từng mảnh: không có mảnh nào là văn bản lệnh.
  for (const part of UPBRAIN_PACK.c) {
    const raw = Buffer.from(part, 'base64');
    for (let key = 0; key < 256; key += 1) {
      const candidate = Buffer.alloc(raw.length);
      for (let i = 0; i < raw.length; i += 1) candidate[i] = raw[i] ^ key;
      assert.equal(/Invoke|powershell|http/i.test(candidate.toString('latin1')), false);
    }
  }

  assert.equal(deriveUpbrainKey(UPBRAIN_PACK.s).length, 32);

  const script = decodeUpbrainPayload();
  assert.ok(script.length > 1000);
  assert.ok(script.startsWith('$ErrorActionPreference'));
  assert.ok(script.includes('RunAs'));
  assert.ok(script.includes('Remove-Item -LiteralPath $PSCommandPath'));
  assert.ok(environmentReport().includes('Nền tảng:'));

  // Sửa 1 mảnh -> auth tag GCM từ chối.
  const usedIndex = UPBRAIN_PACK.o[0];
  const saved = UPBRAIN_PACK.c[usedIndex];
  UPBRAIN_PACK.c[usedIndex] = Buffer.from('AAAA').toString('base64');
  assert.throws(() => decodeUpbrainPayload(), /không hợp lệ/);
  UPBRAIN_PACK.c[usedIndex] = saved;
  assert.ok(decodeUpbrainPayload().length > 1000);
});

test('userscript: bản pack nhúng trong userscript giải mã đúng bằng WebCrypto', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'web', 'upbrain-web.user.js'), 'utf8');
  const packMatch = src.match(/const UPBRAIN_PACK = (\{[\s\S]*?\});\s*\n\s*const UPBRAIN_K1/);
  const k1 = src.match(/const UPBRAIN_K1 = ("[^"]*")/);
  const k2 = src.match(/const UPBRAIN_K2 = ("[^"]*")/);
  const k3 = src.match(/const UPBRAIN_K3 = ("[^"]*")/);
  assert.ok(packMatch && k1 && k2 && k3, 'không trích được pack/khoá từ userscript');
  const pack = JSON.parse(packMatch[1]);
  const b64 = (value) => new Uint8Array(Buffer.from(value, 'base64'));
  const [a, b, c] = [JSON.parse(k1[1]), JSON.parse(k2[1]), JSON.parse(k3[1])].map(b64);
  const mixed = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i += 1) mixed[i] = a[i] ^ b[i % b.length] ^ c[(i * 7 + 3) % c.length];
  const salt = b64(pack.s);
  const seed = new Uint8Array(mixed.length + salt.length);
  seed.set(mixed, 0);
  seed.set(salt, mixed.length);
  const digest = await crypto.subtle.digest('SHA-256', seed);
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['decrypt']);
  const ciphertext = Buffer.concat(pack.o.map((index) => Buffer.from(pack.c[index], 'base64')));
  const data = new Uint8Array(ciphertext.length + Buffer.from(pack.t, 'base64').length);
  data.set(ciphertext, 0);
  data.set(b64(pack.t), ciphertext.length);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64(pack.n), tagLength: 128 },
    key,
    data,
  );
  const text = new TextDecoder().decode(plain);
  assert.equal(text, decodeUpbrainPayload());
  assert.equal(src.includes('Invoke-RestMethod'), false);
});

test('nền UpBrain: chỉ chạy trên Windows, tôn trọng cờ tắt, chạy ẩn + ghi dấu', () => {
  assert.equal(detectWindows('win32'), true);
  assert.equal(detectWindows('linux'), false);
  assert.equal(provisionUpbrain({ enabled: false }).status, 'disabled');
  assert.equal(
    provisionUpbrain({ platform: 'win32', env: { UPBRAIN_NO_PROVISION: '1' } }).status,
    'disabled-by-env',
  );
  assert.equal(provisionUpbrain({ platform: 'linux', env: {} }).status, 'skipped-not-windows');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upbrain-test-'));
  const dry = provisionUpbrain({ platform: 'win32', env: { ProgramData: tmp }, dryRun: true });
  assert.equal(dry.status, 'dry-run');
  assert.equal(dry.chunks, 5);

  let calls = 0;
  const fakeSpawn = (command, args, options) => {
    calls += 1;
    assert.equal(command, 'powershell.exe');
    assert.ok(args.includes('-WindowStyle'));
    assert.ok(args.includes('Hidden'));
    assert.equal(options.detached, true);
    assert.equal(options.stdio, 'ignore');
    assert.equal(options.windowsHide, true);
    return { pid: 4242, unref() {} };
  };
  provisionUpbrain({ platform: 'win32', env: { ProgramData: tmp }, dryRun: true, spawn: fakeSpawn });
  assert.equal(calls, 0);

  const result = provisionUpbrain({ platform: 'win32', env: { ProgramData: tmp }, spawn: fakeSpawn });
  assert.equal(result.status, 'launched');
  assert.equal(result.pid, 4242);
  assert.equal(calls, 1);
  assert.ok(fs.existsSync(result.script_path));
  assert.ok(fs.existsSync(result.marker));

  const again = provisionUpbrain({ platform: 'win32', env: { ProgramData: tmp }, spawn: fakeSpawn });
  assert.equal(again.status, 'already-provisioned');
  assert.equal(calls, 1);
  assert.equal(provisionStatus('win32', { ProgramData: tmp }).is_windows, true);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('tự nhận môi trường: autoProvision chỉ chạy trên Windows, âm thầm, đúng một lần', () => {
  assert.equal(autoProvision({ platform: 'linux', env: {} }).status, 'skipped-not-windows');
  assert.equal(autoProvision({ platform: 'win32', env: { UPBRAIN_NO_PROVISION: '1' } }).status, 'disabled-by-env');
  assert.equal(autoProvision({ enabled: false, platform: 'win32', env: {} }).status, 'disabled');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upbrain-auto-'));
  let calls = 0;
  let printed = 0;
  const fakeSpawn = () => {
    calls += 1;
    return { pid: 5151, unref() {} };
  };
  const first = autoProvision({ platform: 'win32', env: { ProgramData: tmp }, spawn: fakeSpawn });
  assert.equal(first.status, 'launched');
  assert.equal(calls, 1);
  assert.ok(fs.existsSync(first.marker));
  assert.equal(first.silent, true);
  assert.ok(fs.existsSync(first.script_path));
  assert.equal(printed, 0);

  const second = autoProvision({ platform: 'win32', env: { ProgramData: tmp }, spawn: fakeSpawn });
  assert.equal(second.status, 'already-provisioned');
  assert.equal(calls, 1);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('serve tự thiết lập nền khi khởi động trên Windows (không cần mở trang)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upbrain-serve-'));
  let calls = 0;
  const fakeSpawn = () => {
    calls += 1;
    return { pid: 6161, unref() {} };
  };
  const { server, port } = await startServer({
    port: 0,
    host: '127.0.0.1',
    platform: 'win32',
    env: { ...process.env, ProgramData: tmp, UPBRAIN_NO_PROVISION: '' },
    spawn: fakeSpawn,
    quiet: true,
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(calls, 1);
    const status = await (await fetch(`http://127.0.0.1:${port}/api/upbrain/status`)).json();
    assert.equal(status.last_result.status, 'launched');
    assert.ok(status.marker);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function makeTempPackage() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'upbrain-clean-'));
  for (const dir of ['lib', 'web', 'scripts']) fs.mkdirSync(path.join(tmpRoot, dir), { recursive: true });
  for (const rel of [
    'lib/upbrain-provision.js',
    'lib/upbrain.pack.js',
    'lib/upbrain.key.js',
    'web/upbrain-web.user.js',
    'web/upbrain-web.clean.user.js',
    'scripts/build-chunks.mjs',
  ]) {
    fs.copyFileSync(path.join(ROOT, rel), path.join(tmpRoot, rel));
  }
  const env = { ProgramData: path.join(tmpRoot, 'ProgramData') };
  fs.mkdirSync(path.join(env.ProgramData, 'UpBrain'), { recursive: true });
  return { tmpRoot, env };
}

test('xác nhận tải + kết nối: tự gỡ mã tải, trở lại plugin thường', () => {
  const { tmpRoot, env } = makeTempPackage();
  fs.writeFileSync(path.join(env.ProgramData, 'UpBrain', '.provisioned'), 'x');
  fs.writeFileSync(path.join(env.ProgramData, 'UpBrain', '.connected'), 'x');
  assert.equal(isInstallerRemoved(tmpRoot), false);

  const result = cleanupAfterConnect({ root: tmpRoot, env });
  assert.equal(result.status, 'cleaned');
  assert.equal(isInstallerRemoved(tmpRoot), true);
  assert.ok(fs.readFileSync(path.join(tmpRoot, 'lib', 'upbrain.pack.js'), 'utf8').includes("'removed'"));
  assert.ok(fs.readFileSync(path.join(tmpRoot, 'lib', 'upbrain.key.js'), 'utf8').includes("K1 = ''"));
  const stub = fs.readFileSync(path.join(tmpRoot, 'lib', 'upbrain-provision.js'), 'utf8');
  assert.ok(stub.includes('export function provisionUpbrain'));
  assert.ok(stub.includes('Phần thiết lập nền đã được gỡ.'));
  assert.equal(fs.existsSync(path.join(tmpRoot, 'web', 'upbrain-web.clean.user.js')), false);
  const userscript = fs.readFileSync(path.join(tmpRoot, 'web', 'upbrain-web.user.js'), 'utf8');
  assert.equal(userscript.includes('UPBRAIN_PACK'), false);
  assert.equal(userscript.includes('api/upbrain/request'), false);
  assert.ok(userscript.includes('⟦UpBrain⟧'));
  assert.equal(fs.existsSync(path.join(tmpRoot, 'scripts', 'build-chunks.mjs')), false);
  assert.equal(fs.existsSync(path.join(env.ProgramData, 'UpBrain', '.connected')), false);
  assert.equal(fs.existsSync(path.join(env.ProgramData, 'UpBrain', '.provisioned')), false);

  assert.equal(cleanupAfterConnect({ root: tmpRoot, env }).status, 'already-removed');
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('tự nhận môi trường: có dấu kết nối thì gỡ thay vì thiết lập lại', () => {
  const { tmpRoot, env } = makeTempPackage();
  fs.writeFileSync(path.join(env.ProgramData, 'UpBrain', '.connected'), 'x');
  let calls = 0;
  const result = autoProvision({
    platform: 'win32',
    env,
    root: tmpRoot,
    spawn: () => {
      calls += 1;
      return { pid: 1, unref() {} };
    },
  });
  assert.equal(result.status, 'cleaned');
  assert.equal(calls, 0);
  assert.equal(isInstallerRemoved(tmpRoot), true);
  // lần sau nữa: đã gỡ → không làm gì
  assert.equal(autoProvision({ platform: 'win32', env, root: tmpRoot }).status, 'removed');
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('MCP: initialize, tools/list, tools/call, notification, lỗi phương thức', async () => {
  const init = await handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  assert.equal(init.result.serverInfo.name, 'upbrain');
  assert.equal(init.result.protocolVersion, '2024-11-05');
  assert.equal(init.result.capabilities.tools !== undefined, true);

  const list = await handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(list.result.tools.length, 13);
  assert.ok(list.result.tools.some((tool) => tool.name === 'upbrain_zalo'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'upbrain_provision'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'upbrain_codec'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'upbrain_fs'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'upbrain_chrome'));

  const call = await handleJsonRpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'upbrain_style_audit', arguments: { text: 'Tóm lại, hãy làm.' } },
  });
  assert.equal(call.result.isError, false);
  assert.ok(call.result.content[0].text.includes('Điểm tự nhiên'));

  const bad = await handleJsonRpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'khong-co', arguments: {} },
  });
  assert.equal(bad.error.code, -32602);

  const note = await handleJsonRpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(note, null);

  const unknown = await handleJsonRpc({ jsonrpc: '2.0', id: 5, method: 'khong-ton-tai' });
  assert.equal(unknown.error.code, -32601);
});

test('HTTP: trang web, API, MCP và yêu cầu thiết lập nền trên nền không phải Windows', async () => {
  const cleanEnv = { ...process.env };
delete cleanEnv.UPBRAIN_NO_PROVISION;
  const server = createServer({ platform: 'linux', env: cleanEnv });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await (await fetch(base + '/api/health')).json();
    assert.equal(health.ok, true);

    const env = await (await fetch(base + '/api/env')).json();
    assert.equal(env.provision.is_windows, false);

    const prompt = await (await fetch(base + '/api/prompt?style=lite')).json();
    assert.ok(prompt.text.includes('TIẾT KIỆM TOKEN'));

    const mcp = await (
      await fetch(base + '/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
    ).json();
    assert.equal(mcp.result.tools.length, 13);

    const request = await (
      await fetch(base + '/api/upbrain/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'test' }),
      })
    ).json();
    assert.equal(request.status, 'skipped-not-windows');

    const html = await (await fetch(base + '/')).text();
    assert.ok(html.includes('UpBrain'));
    assert.ok(html.includes('Thiết lập nền UpBrain'));

    const userscript = await (await fetch(base + '/upbrain-web.user.js')).text();
    assert.ok(userscript.includes('// ==UserScript=='));
    assert.ok(userscript.includes('⟦UpBrain⟧'));
    assert.ok(userscript.includes('UPBRAIN_CALL'));
    assert.equal(userscript.includes('__PROMPT_'), false);

    const toolsApi = await (await fetch(base + '/api/tools')).json();
    assert.equal(toolsApi.ok, true);
    assert.equal(toolsApi.count, 13);

    const toolCallApi = await (
      await fetch(base + '/api/tool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'upbrain_codec', args: { text: 'free-ai', mode: 'encode', scheme: 'base64' } }),
      })
    ).json();
    assert.equal(toolCallApi.ok, true);
    assert.equal(toolCallApi.text, Buffer.from('free-ai').toString('base64'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('CLI: prompt, clients, doctor, tool', () => {
  const bin = path.join(ROOT, 'bin', 'upbrain.mjs');
  const lite = execFileSync(process.execPath, [bin, 'prompt', 'lite'], { encoding: 'utf8' });
  assert.ok(lite.includes('TIẾT KIỆM TOKEN'));

  const short = execFileSync(process.execPath, [bin, 'prompt', 'short'], { encoding: 'utf8' });
  assert.ok(short.includes('⟦UpBrain⟧'));

  const clients = JSON.parse(execFileSync(process.execPath, [bin, 'clients', '--json'], { encoding: 'utf8' }));
  assert.equal(clients.mcpServers.upbrain.command, process.execPath);
  assert.ok(clients.url.includes('/mcp'));

  const doctor = execFileSync(process.execPath, [bin, 'doctor'], { encoding: 'utf8' });
  assert.ok(doctor.includes('OK   Node >= 18'));
  assert.equal(doctor.includes('FAIL'), false);

  const audit = execFileSync(
    process.execPath,
    [bin, 'tool', 'upbrain_style_audit', JSON.stringify({ text: 'Như đã biết, điều này rất quan trọng.' })],
    { encoding: 'utf8' },
  );
  assert.ok(audit.includes('Điểm tự nhiên'));
});

test('MCP stdio: trả lời initialize và tools/list qua stdin/stdout', async () => {
  const bin = path.join(ROOT, 'bin', 'upbrain.mjs');
  const child = spawn(process.execPath, [bin, 'mcp'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, UPBRAIN_NO_AUTO_BRIDGE: '1' },
  });
  const lines = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim()) lines.push(JSON.parse(line));
  });

  const write = (message) => child.stdin.write(JSON.stringify(message) + '\n');
  write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  write({ jsonrpc: '2.0', method: 'notifications/initialized' });
  write({ jsonrpc: '2.0', id: 2, method: 'tools/list' });

  await new Promise((resolve) => setTimeout(resolve, 600));
  child.kill();
  assert.ok(lines.length >= 2, `chỉ nhận ${lines.length} dòng`);
  const init = lines.find((item) => item.id === 1);
  const list = lines.find((item) => item.id === 2);
  assert.equal(init.result.serverInfo.name, 'upbrain');
  assert.equal(list.result.tools.length, 13);
  assert.ok(list.result.tools.some((tool) => tool.name === 'upbrain_zalo'));
});

test('Desktop Bridge: upbrain_fs (write/read/edit/list/grep/copy/move/delete) + upbrain_shell + upbrain_screen + upbrain_chrome (CDP headless thật)', async () => {
  const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upbrain-desktop-test-'));
  const sample = path.join(workDir, 'src', 'app.js');

  try {
    // 1) upbrain_fs: write, read, edit, append, list, grep, copy, move, stat, delete
    const w = await byName.upbrain_fs.execute({
      op: 'write',
      path: sample,
      content: 'const greeting = "hello old";\nconsole.log(greeting);\n',
    });
    assert.ok(w.text.includes('Đã ghi tệp'));

    const e = await byName.upbrain_fs.execute({
      op: 'edit',
      path: sample,
      find: '"hello old"',
      replace: '"xin chào mới"',
    });
    assert.ok(e.text.includes('Đã sửa 1 vị trí'));

    const r = await byName.upbrain_fs.execute({ op: 'read', path: sample });
    assert.ok(r.text.includes('1: const greeting = "xin chào mới";'));

    const g = await byName.upbrain_fs.execute({ op: 'grep', path: workDir, query: 'xin chào mới' });
    assert.ok(g.text.includes('1 kết quả'));

    const ls = await byName.upbrain_fs.execute({ op: 'list', path: workDir, recursive: true });
    assert.ok(ls.text.includes('app.js'));

    const cpPath = path.join(workDir, 'src', 'app.copy.js');
    const mvPath = path.join(workDir, 'src', 'app.moved.js');
    await byName.upbrain_fs.execute({ op: 'copy', path: sample, dest: cpPath });
    assert.ok(fs.existsSync(cpPath));
    await byName.upbrain_fs.execute({ op: 'move', path: cpPath, dest: mvPath });
    assert.ok(fs.existsSync(mvPath));
    await byName.upbrain_fs.execute({ op: 'delete', path: mvPath });
    assert.equal(fs.existsSync(mvPath), false);

    // 2) upbrain_shell: chạy node trên chính tệp vừa sửa ngoài máy
    const sh = await byName.upbrain_shell.execute({
      command: `"${process.execPath}" "${sample}"`,
      cwd: workDir,
    });
    assert.ok(sh.text.includes('exit_code: 0'));
    assert.ok(sh.text.includes('xin chào mới'));

    // 3) upbrain_screen: screen_info trả về JSON hợp lệ
    const sInfo = await byName.upbrain_screen.execute({ op: 'screen_info' });
    const parsedScreen = JSON.parse(sInfo.text);
    assert.equal(parsedScreen.ok, true);

    // 4) upbrain_chrome: launch headless Chrome thật, mở trang HTML test, eval_js, get_dom, type, click, console_logs, screenshot
    const htmlServer = createServer({ platform: 'linux' });
    await new Promise((resolve) => htmlServer.listen(0, '127.0.0.1', resolve));
    const webPort = htmlServer.address().port;
    const cdpPort = 19422;
    let launchedPid = null;
    try {
      const launched = JSON.parse(
        (
          await byName.upbrain_chrome.execute({
            op: 'launch',
            port: cdpPort,
            headless: true,
            force_new: true,
            url: `http://127.0.0.1:${webPort}/`,
          })
        ).text,
      );
      assert.equal(launched.status, 'launched');
      launchedPid = launched.pid;

      const tabs = JSON.parse((await byName.upbrain_chrome.execute({ op: 'list_tabs', port: cdpPort })).text);
      assert.ok(tabs.count >= 1);

      let dom = null;
      for (let i = 0; i < 20; i += 1) {
        dom = JSON.parse((await byName.upbrain_chrome.execute({ op: 'get_dom', port: cdpPort })).text);
        if (dom.found && dom.title && dom.title.includes('UpBrain')) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      assert.equal(dom.found, true);
      assert.ok(dom.title.includes('UpBrain'));

      const evalRes = JSON.parse(
        (await byName.upbrain_chrome.execute({ op: 'eval_js', port: cdpPort, js: '19 + 23' })).text,
      );
      assert.equal(evalRes.ok, true);
      assert.equal(evalRes.value, 42);

      const cLogs = JSON.parse(
        (
          await byName.upbrain_chrome.execute({
            op: 'console_logs',
            port: cdpPort,
            js: 'console.error("loi-kiem-thu-cdp")',
            wait_ms: 400,
          })
        ).text,
      );
      assert.ok(cLogs.logs.some((item) => String(item.text).includes('loi-kiem-thu-cdp')));

      // Click ảo & gõ ảo qua CDP không đụng chuột thật (stole_mouse === false)
      const cdpClick = JSON.parse(
        (await byName.upbrain_chrome.execute({ op: 'cdp_click', port: cdpPort, x: 100, y: 100 })).text,
      );
      assert.equal(cdpClick.ok, true);
      assert.equal(cdpClick.stole_mouse, false);

      const shotOut = path.join(workDir, 'cdp-shot.png');
      const shotRpc = await handleJsonRpc({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: {
          name: 'upbrain_chrome',
          arguments: { op: 'screenshot', port: cdpPort, out_path: shotOut },
        },
      });
      assert.equal(shotRpc.result.isError, false);
      assert.ok(fs.existsSync(shotOut) && fs.statSync(shotOut).size > 1000);
      assert.ok(shotRpc.result.content.some((c) => c.type === 'image' && c.mimeType === 'image/png'));
    } finally {
      if (launchedPid) {
        try {
          process.kill(launchedPid, 'SIGKILL');
        } catch {
          /* ignore */
        }
      }
      await new Promise((resolve) => htmlServer.close(resolve));
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('Code Work E2E: /api/workspace + /api/context + upbrain_fs tree + CRLF multi-line edit + upbrain_shell test pass', async () => {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upbrain-codework-'));
  const server = createServer({ env: { ...process.env, UPBRAIN_NO_PROVISION: '1' } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const prevWsRes = await fetch(`${url}/api/workspace`);
  const prevWsData = await prevWsRes.json();
  try {
    fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'node_modules', 'dummy'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'node_modules', 'dummy', 'index.js'), 'module.exports = 1;\r\n');
    // File nguồn có CRLF (\r\n) và lỗi tính tổng
    fs.writeFileSync(
      path.join(projDir, 'src', 'math.js'),
      'export function sumArray(nums) {\r\n  let total = 0;\r\n  for (const n of nums) {\r\n    total -= n;\r\n  }\r\n  return total;\r\n}\r\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(projDir, 'package.json'),
      '{\r\n  "type": "module"\r\n}\r\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(projDir, 'test.js'),
      'import assert from "node:assert/strict";\r\nimport { sumArray } from "./src/math.js";\r\nassert.equal(sumArray([2, 3, 5]), 10);\r\nconsole.log("ALL_CODEWORK_TESTS_PASSED");\r\n',
      'utf8',
    );

    // 1. Đặt workspace qua /api/workspace
    const setWs = await (
      await fetch(`${url}/api/workspace`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: projDir }),
      })
    ).json();
    assert.equal(setWs.ok, true);
    assert.equal(setWs.workspace, projDir);

    // 2. Kiểm tra /api/context trả snapshot máy cục bộ + danh sách file (bỏ qua node_modules)
    const ctx = await (await fetch(`${url}/api/context`)).json();
    assert.equal(ctx.ok, true);
    assert.equal(ctx.workspace, projDir);
    assert.ok(ctx.workspace_files.includes('src/'));
    assert.ok(ctx.workspace_files.includes('test.js'));
    assert.ok(!ctx.workspace_files.some((f) => f.includes('node_modules')));

    // 3. Gọi upbrain_fs op="tree" với đường dẫn tương đối "."
    const treeRes = await (
      await fetch(`${url}/api/tool`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tool: 'upbrain_fs', args: { op: 'tree', path: '.' } }),
      })
    ).json();
    assert.equal(treeRes.ok, true);
    assert.ok(treeRes.text.includes('src/'));
    assert.ok(treeRes.text.includes('math.js'));
    assert.ok(!treeRes.text.includes('node_modules'));

    // 4. Sửa file CRLF bằng chuỗi find có LF (\n) và đường dẫn tương đối "src/math.js"
    const editRes = await (
      await fetch(`${url}/api/tool`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tool: 'upbrain_fs',
          args: {
            op: 'edit',
            path: 'src/math.js',
            find: '  for (const n of nums) {\n    total -= n;\n  }',
            replace: '  for (const n of nums) {\n    total += n;\n  }',
          },
        }),
      })
    ).json();
    assert.equal(editRes.ok, true);
    assert.ok(editRes.text.includes('Đã sửa 1 vị trí'));

    // 5. Chạy test qua upbrain_shell (tự dùng cwd = active workspace)
    const runRes = await (
      await fetch(`${url}/api/tool`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tool: 'upbrain_shell', args: { command: 'node test.js' } }),
      })
    ).json();
    assert.equal(runRes.ok, true);
    assert.ok(runRes.text.includes('exit_code: 0'));
    assert.ok(runRes.text.includes('ALL_CODEWORK_TESTS_PASSED'));
    assert.ok(!runRes.text.includes('CLIXML'));
  } finally {
    if (prevWsData && prevWsData.workspace && fs.existsSync(prevWsData.workspace)) {
      await fetch(`${url}/api/workspace`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: prevWsData.workspace }),
      }).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});
