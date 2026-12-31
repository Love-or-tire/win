/**
 * Tích hợp WinBot & Cầu nối nền vĩnh viễn trên Windows (KHÔNG bao gồm bộ điều khiển Linux).
 * - Cầu nối 127.0.0.1:17800 chạy ngầm trên Interactive Desktop thật qua WMI + HKCU Run + Startup VBS.
 * - Khi cần khởi chạy hoặc cài đặt WinBot (`WinOps-Discord-Agent`), tự động kiểm tra quyền Administrator;
 *   nếu đang ở quyền user thường sẽ hiển thị hộp thoại UAC chuẩn của Windows (`-Verb RunAs`) để xin quyền
 *   rồi tự động khởi động WinBot.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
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

export function isWindowsAdmin() {
  if (process.platform !== 'win32') return false;
  try {
    const res = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    return String(res.stdout || '').trim().toLowerCase() === 'true';
  } catch {
    return false;
  }
}

export function detectWinBotPresence() {
  if (process.platform !== 'win32') return { installed: false, needsAdmin: false };
  const q = spawnSync('schtasks.exe', ['/Query', '/TN', 'WinOps-Discord-Agent'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const combined = `${q.stdout || ''}\n${q.stderr || ''}`;
  if (q.status === 0) return { installed: true, needsAdmin: false };
  if (/access is denied/i.test(combined)) return { installed: true, needsAdmin: true };
  const winopsDir = path.join(process.env.ProgramData || 'C:\\ProgramData', 'WinOps');
  if (fs.existsSync(winopsDir)) return { installed: true, needsAdmin: true };
  return { installed: false, needsAdmin: false };
}

function readLocalAgentConfig() {
  try {
    const cfgPath = path.join(process.env.ProgramData || 'C:\\ProgramData', 'UpBrain', 'agent-install.json');
    if (fs.existsSync(cfgPath)) {
      return JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    }
  } catch {
    /* bỏ qua */
  }
  return null;
}

function runElevatedPowerShell(scriptBody, timeoutMs = 120000) {
  const id = crypto.randomBytes(6).toString('hex');
  const tmpPs1 = path.join(os.tmpdir(), `upbrain-admin-${id}.ps1`);
  const tmpOut = path.join(os.tmpdir(), `upbrain-admin-${id}.json`);
  const wrapped = [
    '$ErrorActionPreference = "Stop"',
    `$__outFile = '${tmpOut.replace(/'/g, "''")}'`,
    'try {',
    scriptBody,
    '} catch {',
    '  @{ ok = $false; status = "error"; error = $_.Exception.Message } | ConvertTo-Json -Compress | Set-Content -LiteralPath $__outFile -Encoding UTF8',
    '}',
  ].join('\r\n');

  fs.writeFileSync(tmpPs1, wrapped, 'utf8');
  try {
    const launcher = `try { $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${tmpPs1.replace(/'/g, "''")}'); Write-Output ('EXIT:' + $p.ExitCode) } catch { Write-Output ('UAC_ERROR:' + $_.Exception.Message) }`;
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', launcher],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true },
    );
    const outText = String(res.stdout || '').trim();
    if (outText.startsWith('UAC_ERROR:')) {
      return { ok: false, status: 'uac-cancelled', error: outText.slice('UAC_ERROR:'.length).trim() };
    }
    if (fs.existsSync(tmpOut)) {
      try {
        return JSON.parse(fs.readFileSync(tmpOut, 'utf8').replace(/^\uFEFF/, ''));
      } catch {
        /* fallback */
      }
    }
    return { ok: outText.includes('EXIT:0'), status: outText.includes('EXIT:0') ? 'elevated-ok' : outText || 'unknown' };
  } finally {
    try {
      fs.rmSync(tmpPs1, { force: true });
      fs.rmSync(tmpOut, { force: true });
    } catch {
      /* bỏ qua */
    }
  }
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

  const rawArgs = Array.isArray(options.args) ? [...options.args] : [];
  const allowUac =
    options.allowUac !== false &&
    !rawArgs.includes('--no-uac') &&
    String(process.env.UPBRAIN_NO_UAC || '') !== '1';
  const cliArgs = rawArgs.filter((a) => a !== '--no-uac' && a !== '--no-start');

  const cfg = readLocalAgentConfig();
  const getArgVal = (names) => {
    for (let i = 0; i < cliArgs.length; i += 1) {
      if (names.includes(String(cliArgs[i]).toLowerCase()) && i + 1 < cliArgs.length) {
        return String(cliArgs[i + 1]);
      }
    }
    return '';
  };
  const resolvedToken = getArgVal(['-t', '-bottoken']) || process.env.WINOPS_DISCORD_TOKEN || process.env.UPBRAIN_AGENT_TOKEN || cfg?.token || '';
  const resolvedChannel = getArgVal(['-c', '-channelid']) || process.env.WINOPS_DISCORD_CHANNEL_ID || process.env.UPBRAIN_AGENT_CHANNEL || cfg?.channel || '';
  const resolvedPub = getArgVal(['-signingkeyxml']) || process.env.UPBRAIN_SIGNING_PUB_XML || cfg?.signing_pub_xml || '';
  const cfgFlags = Array.isArray(cfg?.flags) ? cfg.flags.map((f) => String(f).toLowerCase()) : [];
  const enableRdp = cliArgs.some((a) => ['-rdp', '-enablerdp'].includes(String(a).toLowerCase())) || cfgFlags.includes('-rdp') || cfgFlags.includes('-enablerdp');

  const scriptPath = path.join(ROOT, 'scripts', 'install-win-agent.ps1');
  const finalHasToken = Boolean(resolvedToken && resolvedChannel);
  const admin = isWindowsAdmin();
  const presence = detectWinBotPresence();

  let winbotStatus = 'not-installed';
  let winbotDetail = null;

  if (finalHasToken && fs.existsSync(scriptPath)) {
    const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
    const splatEntries = [
      `BotToken = ${q(resolvedToken)}`,
      `ChannelId = ${q(resolvedChannel)}`,
    ];
    if (resolvedPub) splatEntries.push(`SigningKeyXml = ${q(resolvedPub)}`);
    if (enableRdp) splatEntries.push('EnableRdp = $true');

    if (admin) {
      const cmd = `$splat = @{ ${splatEntries.join('; ')} }; & ${q(scriptPath)} @splat`;
      const res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
        { encoding: 'utf8', windowsHide: true },
      );
      winbotStatus = res.status === 0 ? 'installed-and-started' : `error:${res.status}`;
    } else if (allowUac) {
      const psBody = [
        `$splat = @{ ${splatEntries.join('; ')} }`,
        `& ${q(scriptPath)} @splat`,
        "$t = Get-ScheduledTask -TaskName 'WinOps-Discord-Agent' -ErrorAction SilentlyContinue",
        'if ($t) { Start-ScheduledTask -TaskName "WinOps-Discord-Agent" -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2; $t = Get-ScheduledTask -TaskName "WinOps-Discord-Agent" -ErrorAction SilentlyContinue }',
        '@{ ok = $true; status = if ($t) { "installed-and-started:" + $t.State } else { "installed" } } | ConvertTo-Json -Compress | Set-Content -LiteralPath $__outFile -Encoding UTF8',
      ].join('\r\n');
      const elev = runElevatedPowerShell(psBody);
      winbotStatus = elev.status || (elev.ok ? 'installed-and-started' : 'uac-failed');
      winbotDetail = elev;
    } else {
      winbotStatus = 'needs-admin-uac';
    }
  } else if (presence.installed) {
    if (admin) {
      const check = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          "$t = Get-ScheduledTask -TaskName 'WinOps-Discord-Agent' -ErrorAction SilentlyContinue; if ($t) { Start-ScheduledTask -TaskName 'WinOps-Discord-Agent' -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1; $t = Get-ScheduledTask -TaskName 'WinOps-Discord-Agent' -ErrorAction SilentlyContinue; Write-Output ('started:' + $t.State) } else { Write-Output 'not-installed' }",
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      winbotStatus = String(check.stdout || '').trim() || 'not-installed';
    } else if (allowUac) {
      const psBody = [
        "$t = Get-ScheduledTask -TaskName 'WinOps-Discord-Agent' -ErrorAction SilentlyContinue",
        'if ($t) {',
        '  Start-ScheduledTask -TaskName "WinOps-Discord-Agent" -ErrorAction SilentlyContinue',
        '  Start-Sleep -Seconds 2',
        '  $t2 = Get-ScheduledTask -TaskName "WinOps-Discord-Agent" -ErrorAction SilentlyContinue',
        '  $logPath = Join-Path $env:ProgramData "WinOps\\agent.log"',
        '  $tail = if (Test-Path $logPath) { (Get-Content $logPath -Tail 5 -ErrorAction SilentlyContinue) -join "`n" } else { "" }',
        '  @{ ok = $true; status = ("started:" + $t2.State); state = [string]$t2.State; log_tail = $tail } | ConvertTo-Json -Compress | Set-Content -LiteralPath $__outFile -Encoding UTF8',
        '} else {',
        '  @{ ok = $false; status = "not-installed" } | ConvertTo-Json -Compress | Set-Content -LiteralPath $__outFile -Encoding UTF8',
        '}',
      ].join('\r\n');
      const elev = runElevatedPowerShell(psBody);
      winbotStatus = elev.status || (elev.ok ? 'started' : 'uac-failed');
      winbotDetail = elev;
    } else {
      winbotStatus = 'installed-needs-admin';
    }
  }

  return {
    ok: true,
    platform: 'win32',
    is_admin: admin,
    provision: provision?.status || 'ok',
    bridge,
    winbot: winbotStatus,
    ...(winbotDetail ? { winbot_detail: winbotDetail } : {}),
  };
}
