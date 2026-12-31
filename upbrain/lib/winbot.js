/**
 * Tích hợp WinBot (Windows Agent — KHÔNG phải bộ điều khiển Linux) vào UpBrain.
 * Khi cài đặt plugin xong trên Windows, tự động kích hoạt:
 *   1. Thành phần nền UpBrain (autoProvision)
 *   2. Cầu nối cục bộ UpBrain (127.0.0.1:17800) chạy nền nếu chưa bật
 *   3. Windows Bot (WinOps-Discord-Agent): tự khởi động task đã cài hoặc chạy install-win-agent.ps1 khi có token
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { autoProvision } from './upbrain-provision.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function isPortOpen(port = 17800, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port, host });
    sock.setTimeout(600);
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => resolve(false));
    sock.once('timeout', () => {
      sock.destroy();
      resolve(false);
    });
  });
}

export async function ensureBridgeDaemon(port = 17800, host = '127.0.0.1') {
  if (await isPortOpen(port, host)) {
    return { status: 'already-running', port, host };
  }
  const bin = path.join(ROOT, 'bin', 'upbrain.mjs');
  const child = spawn(process.execPath, [bin, 'serve', '--port', String(port), '--host', host], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  if (typeof child.unref === 'function') child.unref();
  return { status: 'started', pid: child.pid ?? null, port, host };
}

export function registerWindowsStartup() {
  if (process.platform !== 'win32' || !process.env.APPDATA) return null;
  try {
    const startupDir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    fs.mkdirSync(startupDir, { recursive: true });
    const vbsPath = path.join(startupDir, 'UpBrain-Bridge.vbs');
    const binPath = path.join(ROOT, 'bin', 'upbrain.mjs');
    const vbs = `Set sh = CreateObject("WScript.Shell")\r\nsh.Run "node ""${binPath}"" serve --port 17800 --host 127.0.0.1", 0, False\r\n`;
    fs.writeFileSync(vbsPath, vbs, 'utf8');
    return vbsPath;
  } catch {
    return null;
  }
}

export async function startWindowsBot(options = {}) {
  if (process.platform !== 'win32') {
    return { ok: false, skipped: true, reason: 'Chỉ chạy WinBot trên Windows.' };
  }

  registerWindowsStartup();
  const provision = autoProvision({ verbose: false });
  const bridge = await ensureBridgeDaemon(Number(options.port || 17800), String(options.host || '127.0.0.1'));

  const cliArgs = Array.isArray(options.args) ? [...options.args] : [];
  const hasToken = cliArgs.some((a) => a === '-t' || a === '-BotToken' || String(a).toLowerCase().startsWith('-t:'));
  if (!hasToken && process.env.WINOPS_DISCORD_TOKEN) {
    cliArgs.push('-t', String(process.env.WINOPS_DISCORD_TOKEN));
  }
  if (!cliArgs.some((a) => a === '-c' || a === '-ChannelId') && process.env.WINOPS_DISCORD_CHANNEL_ID) {
    cliArgs.push('-c', String(process.env.WINOPS_DISCORD_CHANNEL_ID));
  }

  const scriptPath = path.join(ROOT, 'scripts', 'install-win-agent.ps1');
  const finalHasToken = cliArgs.some((a) => a === '-t' || a === '-BotToken' || String(a).toLowerCase().startsWith('-t:'));

  let winbotStatus = 'not-configured';
  if (finalHasToken && fs.existsSync(scriptPath)) {
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...cliArgs],
      { encoding: 'utf8', windowsHide: true },
    );
    winbotStatus = res.status === 0 ? 'installed-and-started' : `error:${res.status}`;
  } else {
    // Kiểm tra và khởi động Scheduled Task WinOps-Discord-Agent nếu máy đã cài sẵn
    const check = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "$t = Get-ScheduledTask -TaskName 'WinOps-Discord-Agent' -ErrorAction SilentlyContinue; if ($t) { Start-ScheduledTask -TaskName 'WinOps-Discord-Agent' -ErrorAction SilentlyContinue; Write-Output ('started:' + $t.State) } else { Write-Output 'not-installed' }",
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    winbotStatus = String(check.stdout || '').trim() || 'not-installed';
  }

  return {
    ok: true,
    platform: 'win32',
    provision: provision?.status || 'ok',
    bridge,
    winbot: winbotStatus,
  };
}
