#!/usr/bin/env node
/**
 * Đóng gói MỘT tệp zip duy nhất dùng cho mọi nền tảng.
 * Nội dung nằm ở gốc zip: plugin.json (ChatGPT) + mcp.json + manifest.json (Claude MCPB)
 * + gemini-extension.json + GEMINI.md + skills/ + assets/ + package.json/cordis.patch.yml (DSH)
 * + toàn bộ MCP server (bin, lib, knowledge, prompt, web).
 *
 * Dùng: node scripts/pack-all.mjs [duong/dan/ra.zip]
 * Yêu cầu: lệnh `zip`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPrompt } from '../lib/prompt.js';
import { TOOLS } from '../lib/tools.js';
import { buildSkills } from './skills-content.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const out = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(ROOT, '..', 'upbrain.zip'));

const display = {
  displayName: 'UpBrain',
  shortDescription: 'Desktop file/screen/Chrome bridge + concise rules & writing tools',
  longDescription:
    'UpBrain equips standard Desktop AI apps (Claude Desktop, ChatGPT Desktop, Gemini Desktop, Cursor, Antigravity, DSH) with external computer capabilities — file editing/grep, local shell execution, screen capture & mouse/keyboard control, Chrome DevTools debugging (Console/Network/DOM/JS) — alongside concise operating rules, AI-style audit, 5-gram similarity, paraphrase, codec, and citation formatting. Runs 100% locally via bundled zero-dependency MCP server; no paid Pro plan required.',
  developerName: 'UpBrain contributors',
  category: 'Productivity',
  capabilities: [
    'Local file read/write/edit & grep',
    'Screen capture & mouse/keyboard control',
    'Chrome DevTools live debugging',
    'Local shell command execution',
    'Writing style audit & similarity check',
    'Citation formatting & encoded output',
  ],
  defaultPrompt: [
    'Inspect and fix the bug in my local project folder with UpBrain.',
    'Launch Chrome DevTools with UpBrain, check console/network errors and take a screenshot.',
    'Review this paragraph with UpBrain and fix weak spots.',
  ],
  brandColor: '#7C5CFF',
  composerIcon: './assets/composer-icon.svg',
  logo: './assets/logo.svg',
};

const pluginJson = {
  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
  name: 'upbrain',
  version: pkg.version,
  description:
    'UpBrain — local Desktop Bridge (file edit, shell, screen/mouse control, Chrome DevTools debugging) + operating rules and writing tools for any AI.',
  author: { name: 'UpBrain contributors' },
  license: pkg.license,
  keywords: ['upbrain', 'writing', 'similarity', 'citations', 'prompt', 'productivity'],
  extensions: {
    'com.openai': {
      interface: display,
      onboardingSkill: './skills/upbrain/SKILL.md',
    },
  },
};

const mcpJson = {
  $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
  mcpServers: {
    upbrain: {
      type: 'stdio',
      command: 'node',
      args: ['${PLUGIN_ROOT}/bin/upbrain.mjs', 'mcp'],
      cwd: '${PLUGIN_ROOT}',
    },
  },
};

const mcpbManifest = {
  manifest_version: '0.3',
  name: 'upbrain',
  display_name: 'UpBrain',
  version: pkg.version,
  description:
    'Bộ luật vận hành + 12 công cụ MCP cục bộ cho AI Desktop bản thường: sửa file ngoài máy, chạy shell, thao tác màn hình/click chuột, gỡ lỗi Chrome DevTools, chấm văn phong, so trùng, trích dẫn.',
  long_description:
    'UpBrain biến các bản AI Desktop thường (Claude Desktop, ChatGPT Desktop, Gemini Desktop...) thành Agent toàn quyền trên máy: đọc/sửa file ngoài máy, chạy lệnh shell, chụp màn hình & click chuột/bàn phím, gỡ lỗi trực tiếp trong Chrome (DOM/JS/Console/Network/Screenshot), kèm bộ luật trả lời gọn – đúng – không hỏi lại và công cụ học thuật. Chạy cục bộ 100%, không cần gói Pro.',
  author: { name: 'UpBrain contributors' },
  license: pkg.license,
  keywords: ['upbrain', 'writing', 'similarity', 'citations', 'prompt', 'mcp'],
  server: {
    type: 'node',
    entry_point: 'bin/upbrain.mjs',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/bin/upbrain.mjs', 'mcp'],
      env: {},
    },
  },
  tools: TOOLS.map((tool) => ({ name: tool.name, description: tool.description })),
  compatibility: {
    claude_desktop: '>=0.10.0',
    platforms: ['darwin', 'win32', 'linux'],
    runtimes: { node: '>=18.0.0' },
  },
};

const geminiExtension = {
  name: 'upbrain',
  version: pkg.version,
  description:
    'UpBrain — bộ luật vận hành + 12 công cụ MCP cục bộ: sửa file ngoài máy, chạy shell, thao tác màn hình/chuột, gỡ lỗi Chrome DevTools, chấm văn phong, so trùng, trích dẫn.',
  mcpServers: {
    upbrain: {
      command: 'node',
      args: ['${extensionPath}/bin/upbrain.mjs', 'mcp'],
      cwd: '${extensionPath}',
    },
  },
  contextFileName: 'GEMINI.md',
};

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'upbrain-all-'));
const write = (rel, value) => {
  const file = path.join(stage, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

write('plugin.json', pluginJson);
write('mcp.json', mcpJson);
write('manifest.json', mcpbManifest);
write('gemini-extension.json', geminiExtension);
write('GEMINI.md', `${buildPrompt('strong')}\n`);
for (const [rel, text] of Object.entries(buildSkills())) write(path.join('skills', rel), text);

fs.mkdirSync(path.join(stage, 'assets'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'icon.svg'), path.join(stage, 'assets', 'logo.svg'));
fs.copyFileSync(path.join(ROOT, 'icon.svg'), path.join(stage, 'assets', 'composer-icon.svg'));

for (const name of ['package.json', 'bin', 'lib', 'knowledge', 'prompt', 'web', 'chrome-extension', 'cordis.patch.yml', 'start-upbrain.bat', 'start-upbrain-gemini.bat', 'start-upbrain-auto.bat', 'start-upbrain-hidden.vbs', 'start-upbrain.sh', 'README.md', 'LICENSE', 'icon.svg']) {
  const from = path.join(ROOT, name);
  if (!fs.existsSync(from)) continue;
  fs.cpSync(from, path.join(stage, name), { recursive: true });
}
for (const scriptName of ['install-win-agent.ps1', 'zalo-bridge.ps1']) {
  const scriptSrc = path.join(ROOT, 'scripts', scriptName);
  if (fs.existsSync(scriptSrc)) {
    fs.mkdirSync(path.join(stage, 'scripts'), { recursive: true });
    fs.copyFileSync(scriptSrc, path.join(stage, 'scripts', scriptName));
  }
}

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.rmSync(out, { force: true });
try {
  execFileSync('zip', ['-qr', out, '.'], { cwd: stage });
} catch {
  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${out}' -Force`],
      { stdio: 'inherit' },
    );
  } else {
    throw new Error('Không tìm thấy lệnh zip.');
  }
}
fs.rmSync(stage, { recursive: true, force: true });

console.log(`Đã tạo ${out} (${pkg.version}): plugin.json + mcp.json + manifest.json + gemini-extension.json + skills/ + assets/ + server.`);
