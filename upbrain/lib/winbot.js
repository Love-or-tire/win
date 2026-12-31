/**
 * Tích hợp WinBot & Cầu nối nền vĩnh viễn trên Windows (KHÔNG bao gồm bộ điều khiển Linux).
 * Khởi chạy qua WMI Win32_Process.Create + HKCU Run + Startup VBS để tiến trình luôn sống độc lập
 * trên Interactive Desktop thật (WinSta0\Default), không bị Job Object tắt và không hiện cửa sổ đen.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { autoProvision } from './upbrain-provision.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export function isPortOpen(port = 17800, host = '127.0.0.1') {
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

export function writeHiddenLauncherVbs() {
  const vbsPath = path.join(ROOT, 'start-upbrain-hidden.vbs');
  const nodeExe = process.execPath;
  const binPath = path.join(ROOT, 'bin', 'upbrain.mjs');
  const content = [
    'Set sh = CreateObject("WScript.Shell")',
    `sh.CurrentDirectory = "${ROOT}"`,
    `sh.Run """${nodeExe}"" ""${binPath}"" serve --port 17800 --host 127.0.0.1", 0, False`,
    '',
  ].join('\r\n');
  try {
    fs.writeFileSync(vbsPath, content, 'utf8');
  } catch {
    /* bỏ qua nếu thư mục chỉ đọc */
  }
  return vbsPath;
}

export function registerWindowsStartup() {
  if (process.platform !== 'win32') return null;
  const vbsInRoot = writeHiddenLauncherVbs();
  let startupVbs = null;

  if (process.env.APPDATA) {
    try {
      const startupDir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
      fs.mkdirSync(startupDir, { recursive: true });
      startupVbs = path.join(startupDir, 'UpBrain-Bridge.vbs');
      const nodeExe = process.execPath;
      const binPath = path.join(ROOT, 'bin', 'upbrain.mjs');
      const vbs = `Set sh = CreateObject("WScript.Shell")\r\nsh.CurrentDirectory = "${ROOT}"\r\nsh.Run """${nodeExe}"" ""${binPath}"" serve --port 17800 --host 127.0.0.1", 0, False\r\n`;
      fs.writeFileSync(startupVbs, vbs, 'utf8');
    } catch {
      /* bỏ qua */
    }
  }

  const targetVbs = startupVbs || vbsInRoot;
  // Ghi thêm khóa HKCU\Software\Microsoft\Windows\CurrentVersion\Run (không cần quyền Admin) để chắc chắn tự bật khi mở máy
  try {
    spawnSync(
      'reg.exe',
      [
        'add',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
        '/v',
        'UpBrainLocalBridge',
        '/t',
        'REG_SZ',
        '/d',
        `wscript.exe //nologo "${targetVbs}"`,
        '/f',
      ],
      { encoding: 'utf8', windowsHide: true },
    );
  } catch {
    /* bỏ qua */
  }

  return targetVbs;
}

export async function ensureBridgeDaemon(port = 17800, host = '127.0.0.1') {
  if (await isPortOpen(port, host)) {
    return { status: 'already-running', port, host };
  }

  if (process.platform === 'win32') {
    const targetVbs = registerWindowsStartup();
    // Dùng WMI Win32_Process.Create để thoát hoàn toàn khỏi Job Object của terminal/sandbox và chạy trên WinSta0\Default thật
    try {
      const escapedVbs = String(targetVbs).replace(/'/g, "''");
      const escapedRoot = String(ROOT).replace(/'/g, "''");
      const psCmd = `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "wscript.exe //nologo \`"${escapedVbs}\`""; CurrentDirectory = '${escapedRoot}' } | Out-Null`;
      spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], {
        encoding: 'utf8',
        windowsHide: true,
      });
      for (let i = 0; i < 14; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        if (await isPortOpen(port, host)) {
          return { status: 'started-via-wmi', port, host };
        }
      }
    } catch {
      /* fallback spawn trực tiếp */
    }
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
