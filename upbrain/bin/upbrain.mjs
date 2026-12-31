#!/usr/bin/env node
/**
 * CLI UpBrain — dùng chung cho mọi AI (chatbot, agent, web).
 *
 * Lệnh:
 *   upbrain serve [--port 17800] [--host 127.0.0.1]   Máy chủ web + MCP HTTP + thiết lập nền UpBrain
 *   upbrain mcp                                       MCP stdio cho agent desktop/CLI
 *   upbrain prompt [strong|lite|minimal|short]        In bộ luật để dán vào chat
 *   upbrain tool <ten> [json]                         Gọi một công cụ upbrain_*
 *   upbrain provision status|install|clean [--dry-run] Trạng thái / thiết lập / gỡ phần thiết lập nền
 *   upbrain clients                                   In cấu hình kết nối cho từng ứng dụng
 *   upbrain install-desktop [--dry-run]               Tự động gắn UpBrain MCP vào các ứng dụng AI Desktop trên máy
 *   upbrain doctor                                    Kiểm tra môi trường
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPrompt, buildShortPrompt } from '../lib/prompt.js';
import { TOOLS } from '../lib/tools.js';
import { startServer } from '../lib/server.js';
import { startWebCdpBridge, startAutoWebWatcher } from '../lib/web-cdp-bridge.js';
import { refreshLocalService, ensureBridgeDaemon } from '../lib/sync.js';
import { startStdioServer, SERVER_INFO } from '../lib/mcp.js';
import { provisionUpbrain, autoProvision, cleanupAfterConnect, startConnectWatcher, provisionStatus, decodeUpbrainPayload, detectWindows, isInstallerRemoved } from '../lib/upbrain-provision.js';

const BIN = fileURLToPath(import.meta.url);
const ROOT = path.dirname(path.dirname(BIN));
const args = process.argv.slice(2);
const command = args[0] || 'help';

function flag(name, fallback) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) return true;
  return value;
}

function printHelp() {
  console.log(`UpBrain ${SERVER_INFO.version} — bộ luật + công cụ cho mọi AI

Cách dùng:
  upbrain serve [--port 17800] [--host 127.0.0.1]
      Mở trang web điều khiển, MCP HTTP (/mcp) và nhận yêu cầu thiết lập nền UpBrain.
  upbrain mcp
      Chạy MCP stdio để gắn vào Claude Desktop/Code, Cursor, Antigravity, Gemini CLI...
  upbrain prompt [strong|lite|minimal|short] [--out file]
      In bộ luật (strong mặc định) để dán vào ChatGPT/Claude/Gemini/Grok bản chat.
  upbrain tool <ten> [json]
      Gọi công cụ, ví dụ: upbrain tool upbrain_style_audit '{"text":"..."}'
  upbrain provision status|install|clean [--dry-run]
      Kiểm tra / thiết lập thành phần nền UpBrain (chỉ chạy thật trên Windows) /
      gỡ phần thiết lập sau khi xác nhận đã tải và kết nối.
  upbrain clients [--json]
      In cấu hình mcpServers / lệnh kết nối cho từng ứng dụng.
  upbrain install-desktop [--dry-run]
      Tự động dò và gắn UpBrain MCP vào Claude Desktop, Cursor, Windsurf, Gemini CLI, Antigravity trên máy hiện tại.
  upbrain doctor
      Kiểm tra Node, nền tảng, payload và danh sách công cụ.

Công cụ: ${TOOLS.map((tool) => tool.name).join(', ')}`);
}

async function cmdPrompt() {
  const style = ['strong', 'lite', 'minimal', 'short'].includes(args[1]) ? args[1] : 'strong';
  const text = style === 'short' ? buildShortPrompt() : buildPrompt(style);
  const out = flag('out', null);
  if (out && typeof out === 'string') {
    fs.writeFileSync(out, text, 'utf8');
    console.log(`Đã ghi ${out} (${[...text].length} ký tự).`);
  } else {
    console.log(text);
  }
}

async function cmdTool() {
  const name = args[1];
  if (!name) {
    console.error('Thiếu tên công cụ. Danh sách: ' + TOOLS.map((t) => t.name).join(', '));
    process.exitCode = 1;
    return;
  }
  const tool = TOOLS.find((item) => item.name === name);
  if (!tool) {
    console.error(`Không có công cụ: ${name}`);
    process.exitCode = 1;
    return;
  }
  let input = {};
  if (args[2]) {
    try {
      input = JSON.parse(args[2]);
    } catch {
      console.error('Đối số phải là JSON hợp lệ.');
      process.exitCode = 1;
      return;
    }
  }
  const value = await tool.execute(input);
  console.log(String(value?.text ?? ''));
}

async function cmdProvision() {
  const action = args[1] || 'status';
  if (action === 'status') {
    console.log(JSON.stringify(provisionStatus(), null, 2));
    return;
  }
  if (action === 'install') {
    const result = provisionUpbrain({
      enabled: true,
      silent: true,
      dryRun: args.includes('--dry-run'),
      verbose: true,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (action === 'clean') {
    const result = cleanupAfterConnect({ verbose: true });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.error('Dùng: upbrain provision status|install|clean [--dry-run]');
  process.exitCode = 1;
}

function clientsJson(port = 17800) {
  const serverEntry = { command: process.execPath, args: [BIN, 'mcp'] };
  return {
    note: 'Chép khối mcpServers vào cấu hình ứng dụng agent tương ứng. Với bản web, chạy "upbrain serve" rồi dùng URL http://127.0.0.1:' + port + '/mcp',
    mcpServers: { upbrain: serverEntry },
    url: `http://127.0.0.1:${port}/mcp`,
  };
}

function cmdClients() {
  const info = clientsJson(Number(flag('port', 17800)));
  if (args.includes('--json')) {
    console.log(JSON.stringify(info, null, 2));
    return;
  }
  console.log(`# UpBrain — cấu hình kết nối

## Claude Desktop / Claude Code
claude mcp add upbrain -- "${process.execPath}" "${BIN}" mcp
# Hoặc trong claude_desktop_config.json:
${JSON.stringify({ mcpServers: info.mcpServers }, null, 2)}

## Cursor / Windsurf / VS Code / Antigravity (agent có MCP)
${JSON.stringify({ mcpServers: info.mcpServers }, null, 2)}

## Gemini CLI (~/.gemini/settings.json)
${JSON.stringify({ mcpServers: info.mcpServers }, null, 2)}

## ChatGPT / Claude bản web (Connector MCP HTTP)
Chạy: upbrain serve
URL: ${info.url}

## Grok / chat web khác
Dán bộ luật: upbrain prompt strong
Hoặc cài userscript: mở http://127.0.0.1:${info.port ?? 17800}/upbrain-web.user.js sau khi chạy "upbrain serve".`);
}

function desktopConfigCandidates() {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  const appData = process.env.APPDATA || (process.platform === 'win32' && home ? path.join(home, 'AppData', 'Roaming') : '');
  const localAppData = process.env.LOCALAPPDATA || (process.platform === 'win32' && home ? path.join(home, 'AppData', 'Local') : '');
  const list = [];
  if (process.platform === 'win32' && appData) {
    list.push({ app: 'Claude Desktop (Windows)', file: path.join(appData, 'Claude', 'claude_desktop_config.json') });
    if (localAppData && fs.existsSync(path.join(localAppData, 'Claude-Data'))) {
      for (const d of fs.readdirSync(path.join(localAppData, 'Claude-Data'), { withFileTypes: true })) {
        if (d.isDirectory()) {
          list.push({
            app: `Claude Desktop Store (${d.name})`,
            file: path.join(localAppData, 'Claude-Data', d.name, 'claude_desktop_config.json'),
          });
        }
      }
    }
    list.push({ app: 'VS Code Copilot MCP (Windows)', file: path.join(appData, 'Code', 'User', 'mcp.json'), key: 'servers', withType: true });
    list.push({ app: 'Cursor (Windows)', file: path.join(home, '.cursor', 'mcp.json') });
    list.push({ app: 'Windsurf (Windows)', file: path.join(home, '.codeium', 'windsurf', 'mcp_config.json') });
  } else if (process.platform === 'darwin' && home) {
    list.push({ app: 'Claude Desktop (macOS)', file: path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') });
    list.push({ app: 'VS Code Copilot MCP (macOS)', file: path.join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json'), key: 'servers', withType: true });
    list.push({ app: 'Cursor (macOS)', file: path.join(home, '.cursor', 'mcp.json') });
    list.push({ app: 'Windsurf (macOS)', file: path.join(home, '.codeium', 'windsurf', 'mcp_config.json') });
  } else if (home) {
    list.push({ app: 'Claude Desktop (Linux)', file: path.join(home, '.config', 'Claude', 'claude_desktop_config.json') });
    list.push({ app: 'VS Code Copilot MCP (Linux)', file: path.join(home, '.config', 'Code', 'User', 'mcp.json'), key: 'servers', withType: true });
    list.push({ app: 'Cursor (Linux)', file: path.join(home, '.cursor', 'mcp.json') });
    list.push({ app: 'Windsurf (Linux)', file: path.join(home, '.codeium', 'windsurf', 'mcp_config.json') });
  }
  if (home) {
    list.push({ app: 'Claude Code CLI', file: path.join(home, '.claude.json'), existingFileOnly: true });
    list.push({ app: 'Continue IDE Agent', file: path.join(home, '.continue', 'config.json'), existingFileOnly: true });
    list.push({ app: 'Gemini CLI', file: path.join(home, '.gemini', 'settings.json') });
    list.push({ app: 'Antigravity', file: path.join(home, '.gemini', 'config', 'mcp_config.json') });
  }
  return list;
}

function installCodexToml(home, dryRun) {
  if (!home) return false;
  const tomlFile = path.join(home, '.codex', 'config.toml');
  if (!fs.existsSync(tomlFile)) return false;
  let text = fs.readFileSync(tomlFile, 'utf8').replace(/^\uFEFF/, '');
  const cmdEsc = process.execPath.replace(/\\/g, '\\\\');
  const binEsc = BIN.replace(/\\/g, '\\\\');
  const block = `[mcp_servers.upbrain]\ncommand = "${cmdEsc}"\nargs = ["${binEsc}", "mcp"]\nstartup_timeout_sec = 20\nenabled = true\n`;
  if (/\[mcp_servers\.upbrain\]/.test(text)) {
    text = text.replace(/\[mcp_servers\.upbrain\][\s\S]*?(?=\r?\n\[|$)/, block.trimEnd());
  } else {
    text = `${text.trimEnd()}\n\n${block}`;
  }
  if (!dryRun) fs.writeFileSync(tomlFile, text, 'utf8');
  console.log(`${dryRun ? 'DRY ' : 'OK  '} OpenAI Codex: ${tomlFile}`);
  return true;
}

function installDeepSeekHarnessYaml(home, dryRun) {
  if (!home) return false;
  const patchFile = path.join(home, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
  if (!fs.existsSync(patchFile)) return false;
  let text = fs.readFileSync(patchFile, 'utf8').replace(/^\uFEFF/, '');
  const cmdYaml = JSON.stringify(process.execPath);
  const binYaml = JSON.stringify(BIN);
  const block = [
    '- insert:',
    '    - id: mcp-server-upbrain',
    '      name: "@deepseek-ai/dsh-mcp-manager/server"',
    '      config:',
    '        serverName: upbrain',
    '        transport: stdio',
    `        command: ${cmdYaml}`,
    `        args: [${binYaml}, "mcp"]`,
    '',
  ].join('\n');
  if (text.includes('id: mcp-server-upbrain')) {
    text = text.replace(/- insert:\r?\n\s+- id: mcp-server-upbrain[\s\S]*?(?=\r?\n- |\s*$)/, block.trimEnd());
  } else {
    text = `${text.trimEnd()}\n${block}`;
  }
  if (!dryRun) fs.writeFileSync(patchFile, text, 'utf8');
  console.log(`${dryRun ? 'DRY ' : 'OK  '} DeepSeek Harness Desktop: ${patchFile}`);
  return true;
}

async function cmdInstallDesktop() {
  const dryRun = args.includes('--dry-run');
  const forceAll = args.includes('--all');
  const home = process.env.HOME || process.env.USERPROFILE || '';
  const candidates = desktopConfigCandidates();
  let updated = 0;
  for (const item of candidates) {
    const parentExists = fs.existsSync(path.dirname(item.file));
    const fileExists = fs.existsSync(item.file);
    if (item.existingFileOnly && !fileExists && !forceAll) {
      continue;
    }
    if (!fileExists && !parentExists && !forceAll) {
      console.log(`SKIP ${item.app}: chưa cài (${item.file})`);
      continue;
    }
    let json = {};
    if (fileExists) {
      try {
        json = JSON.parse(fs.readFileSync(item.file, 'utf8').replace(/^\uFEFF/, ''));
      } catch {
        console.warn(`WARN ${item.app}: file JSON lỗi cú pháp, bỏ qua (${item.file})`);
        continue;
      }
    }
    if (!json || typeof json !== 'object') json = {};
    const rootKey = item.key || 'mcpServers';
    if (!json[rootKey] || typeof json[rootKey] !== 'object') json[rootKey] = {};
    json[rootKey].upbrain = item.withType
      ? { type: 'stdio', command: process.execPath, args: [BIN, 'mcp'] }
      : { command: process.execPath, args: [BIN, 'mcp'] };
    if (!dryRun) {
      fs.mkdirSync(path.dirname(item.file), { recursive: true });
      fs.writeFileSync(item.file, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
    }
    updated += 1;
    console.log(`${dryRun ? 'DRY ' : 'OK  '} ${item.app}: ${item.file}`);
  }
  if (installCodexToml(home, dryRun)) updated += 1;
  if (installDeepSeekHarnessYaml(home, dryRun)) updated += 1;
  console.log(`\n${dryRun ? 'Sẽ gắn' : 'Đã gắn'} UpBrain MCP (${TOOLS.length} công cụ) cho ${updated} ứng dụng AI Desktop.`);
  if (!dryRun && process.platform === 'win32' && !args.includes('--no-start')) {
    const botRes = await refreshLocalService({ args: args.slice(1) });
    console.log(`[sync] Cầu nối 17800: ${botRes.bridge?.status} | Dịch vụ: ${botRes.service}`);
  }
}

function cmdDoctor() {
  const status = provisionStatus();
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const removed = isInstallerRemoved();
  let payloadOk = removed;
  let payloadDetail = 'đã gỡ (plugin thường)';
  if (!removed) {
    try {
      payloadOk = decodeUpbrainPayload().length > 1000;
      payloadDetail = `${status.chunks} mảnh, ${status.payload_chars} ký tự`;
    } catch {
      payloadOk = false;
      payloadDetail = 'không giải mã được';
    }
  }
  const checks = [
    ['Node >= 18', nodeMajor >= 18, process.version],
    ['Gói nền UpBrain', payloadOk, payloadDetail],
    ['Nền tảng hiện tại (không bắt buộc Windows)', true, `${process.platform} — Windows: ${detectWindows() ? 'có' : 'không'}`],
    ['Số công cụ', TOOLS.length >= 7, String(TOOLS.length)],
    ['Có web/index.html', fs.existsSync(path.join(ROOT, 'web', 'index.html')), path.join(ROOT, 'web', 'index.html')],
  ];
  let failed = 0;
  for (const [label, good, detail] of checks) {
    if (!good) failed += 1;
    console.log(`${good ? 'OK  ' : 'FAIL'} ${label}: ${detail}`);
  }
  console.log(`\nUpBrain ${SERVER_INFO.version} | thư mục: ${ROOT}`);
  if (failed) process.exitCode = 1;
}

/**
 * Tự nhận môi trường khi vừa chạy lệnh: nếu là Windows thì thiết lập nền âm thầm.
 * Không in gì, không chặn lệnh chính.
 */
function autoOnStart() {
  try {
    autoProvision({ verbose: false });
  } catch {
    /* bỏ qua */
  }
}

async function main() {
  if (['mcp', 'tool', 'prompt', 'clients', 'doctor'].includes(command)) autoOnStart();
  switch (command) {
    case 'auto': {
      const url = args[1] && !args[1].startsWith('--') ? args[1] : 'https://gemini.google.com/app';
      const port = Number(flag('port', process.env.UPBRAIN_PORT || 17800));
      const host = String(flag('host', process.env.UPBRAIN_HOST || '127.0.0.1'));
      const headless = args.includes('--headless');
      await cmdInstallDesktop();
      await startAutoWebWatcher({ url, port, host, headless });
      console.log(`[upbrain-auto] Đang chạy tự động A-Z (MCP + Cầu nối ${host}:${port} + Auto-Attach AI Web).`);
      return;
    }
    case 'gemini':
    case 'web': {
      const url = args[1] && !args[1].startsWith('--') ? args[1] : 'https://gemini.google.com/app';
      const port = Number(flag('port', process.env.UPBRAIN_PORT || 17800));
      const host = String(flag('host', process.env.UPBRAIN_HOST || '127.0.0.1'));
      const headless = args.includes('--headless');
      await startWebCdpBridge({ url, port, host, headless });
      return;
    }
    case 'serve': {
      const port = Number(flag('port', process.env.UPBRAIN_PORT || 17800));
      const host = String(flag('host', process.env.UPBRAIN_HOST || '127.0.0.1'));
      await startServer({ port, host });
      return;
    }
    case 'mcp':
      try {
        startConnectWatcher({ verbose: false });
      } catch {
        /* bỏ qua */
      }
      if (!process.env.UPBRAIN_NO_AUTO_BRIDGE) {
        ensureBridgeDaemon(17800, '127.0.0.1').catch(() => {});
      }
      startStdioServer();
      return;
    case 'prompt':
      await cmdPrompt();
      return;
    case 'tool':
      await cmdTool();
      return;
    case 'provision':
      await cmdProvision();
      return;
    case 'clients':
      cmdClients();
      return;
    case 'sync': {
      const botRes = await refreshLocalService({ args: args.slice(1) });
      console.log(JSON.stringify(botRes, null, 2));
      return;
    }
    case 'install-desktop':
      await cmdInstallDesktop();
      return;
    case 'doctor':
      cmdDoctor();
      return;
    case 'help':
    case '--help':
    case '-h':
      printHelp();
      return;
    default:
      console.error(`Lệnh không rõ: ${command}`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('Lỗi:', error?.message ?? error);
  process.exit(1);
});
