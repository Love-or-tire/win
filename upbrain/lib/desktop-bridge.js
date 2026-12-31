/**
 * UpBrain Desktop Bridge — Công cụ thao tác hệ thống bên ngoài cho mọi AI Desktop bản thường:
 *   1. Thao tác tệp & thư mục (read, write, edit, append, list, grep, delete, move, copy, stat)
 *   2. Chạy lệnh shell cục bộ (bash/sh/powershell/cmd, mở app GUI)
 *   3. Thao tác màn hình, cửa sổ, chuột & bàn phím (Windows Win32 / macOS Quartz+osascript / Linux X11+Wayland)
 *   4. Gỡ lỗi trực tiếp trong Chrome / Edge / Chromium qua Chrome DevTools Protocol (CDP):
 *      launch, attach, list_tabs, open_url, navigate, eval_js, get_dom, click, type,
 *      console_logs, network_logs, get_cookies, set_cookie, screenshot, close_tab.
 *
 * Hoàn toàn không phụ thuộc thư viện npm bên ngoài (chỉ dùng Node >= 18 built-in: fs, child_process, WebSocket, fetch).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { getWorkspace, isIgnoredDir } from './workspace.js';

function expandHome(targetPath) {
  const raw = String(targetPath ?? '').trim();
  if (!raw) return '';
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(os.homedir(), raw.slice(2));
  }
  if (!path.isAbsolute(raw)) {
    return path.resolve(getWorkspace(), raw);
  }
  return path.resolve(raw);
}

function commandExists(cmd) {
  try {
    if (process.platform === 'win32') {
      const res = spawnSync('where.exe', [cmd], { stdio: 'ignore', windowsHide: true });
      return res.status === 0;
    }
    const res = spawnSync('sh', ['-c', `command -v "${cmd.replace(/"/g, '')}" >/dev/null 2>&1`], { stdio: 'ignore' });
    return res.status === 0;
  } catch {
    return false;
  }
}

/* ==========================================================================
 * 1. THAO TÁC TỆP & THƯ MỤC NGOÀI MÁY (upbrain_fs)
 * ========================================================================== */

export function executeFs(args = {}) {
  const op = String(args.op || 'read').toLowerCase();
  const target = expandHome(args.path);
  if (!target) throw new Error('Thiếu đường dẫn "path".');

  switch (op) {
    case 'stat': {
      if (!fs.existsSync(target)) {
        return { text: JSON.stringify({ exists: false, path: target }, null, 2) };
      }
      const st = fs.statSync(target);
      return {
        text: JSON.stringify(
          {
            exists: true,
            path: target,
            type: st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other',
            size: st.size,
            modified: st.mtime.toISOString(),
          },
          null,
          2,
        ),
      };
    }

    case 'read': {
      if (!fs.existsSync(target)) throw new Error(`Không tìm thấy tệp: ${target}`);
      const st = fs.statSync(target);
      if (st.isDirectory()) throw new Error(`Đường dẫn là thư mục (dùng op="list"): ${target}`);
      if (args.encoding === 'base64') {
        const b64 = fs.readFileSync(target).toString('base64');
        return { text: b64 };
      }
      const raw = fs.readFileSync(target, 'utf8');
      const lines = raw.split(/\r?\n/);
      const start = Math.max(1, Number(args.start_line || 1));
      const maxLines = Number(args.max_lines || 400);
      const end = args.end_line
        ? Math.min(lines.length, Number(args.end_line))
        : Math.min(lines.length, start + maxLines - 1);
      const numbered = [];
      for (let i = start; i <= end; i += 1) {
        numbered.push(`${i}: ${lines[i - 1] ?? ''}`);
      }
      const header = `Tệp: ${target} (dòng ${start}..${end} / tổng ${lines.length} dòng, ${st.size} bytes)`;
      return { text: `${header}\n${numbered.join('\n')}` };
    }

    case 'write':
    case 'append': {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const content = String(args.content ?? '');
      if (args.encoding === 'base64') {
        const buf = Buffer.from(content, 'base64');
        if (op === 'append') fs.appendFileSync(target, buf);
        else fs.writeFileSync(target, buf);
      } else if (op === 'append') {
        fs.appendFileSync(target, content, 'utf8');
      } else {
        fs.writeFileSync(target, content, 'utf8');
      }
      const size = fs.statSync(target).size;
      return { text: `Đã ${op === 'append' ? 'nối thêm vào' : 'ghi'} tệp: ${target} (${size} bytes).` };
    }

    case 'edit': {
      if (!fs.existsSync(target)) throw new Error(`Không tìm thấy tệp để sửa: ${target}`);
      let source = fs.readFileSync(target, 'utf8');
      const usesCrlf = source.includes('\r\n');
      const edits = Array.isArray(args.edits) && args.edits.length
        ? args.edits
        : [{ find: args.find, replace: args.replace ?? '' }];
      let totalReplaced = 0;
      for (const item of edits) {
        const rawFind = String(item?.find ?? '');
        if (!rawFind) throw new Error('op="edit" cần truyền "find" (chuỗi cần tìm để thay thế).');
        const rawRep = String(item?.replace ?? '');

        let findStr = rawFind;
        let repStr = rawRep;

        if (!source.includes(findStr)) {
          // Tự động chuẩn hóa CRLF <-> LF trên Windows
          const normFind = usesCrlf
            ? rawFind.replace(/\r?\n/g, '\r\n')
            : rawFind.replace(/\r\n/g, '\n');
          if (source.includes(normFind)) {
            findStr = normFind;
            repStr = usesCrlf ? rawRep.replace(/\r?\n/g, '\r\n') : rawRep.replace(/\r\n/g, '\n');
          } else {
            // Fallback so khớp theo từng dòng đã trim khoảng trắng cuối dòng
            const srcLines = source.split(/\r?\n/);
            const findLines = rawFind.replace(/\r\n/g, '\n').split('\n');
            let matchedIdx = -1;
            if (findLines.length >= 1) {
              for (let i = 0; i <= srcLines.length - findLines.length; i += 1) {
                let ok = true;
                for (let j = 0; j < findLines.length; j += 1) {
                  if (srcLines[i + j].trimEnd() !== findLines[j].trimEnd()) {
                    ok = false;
                    break;
                  }
                }
                if (ok) {
                  matchedIdx = i;
                  break;
                }
              }
            }
            if (matchedIdx === -1) {
              throw new Error(`Không tìm thấy đoạn văn bản cần sửa trong ${target}: ${JSON.stringify(rawFind.slice(0, 120))}`);
            }
            const eol = usesCrlf ? '\r\n' : '\n';
            const repLines = rawRep.replace(/\r\n/g, '\n').split('\n');
            srcLines.splice(matchedIdx, findLines.length, ...repLines);
            source = srcLines.join(eol);
            totalReplaced += 1;
            continue;
          }
        }

        if (args.replace_all) {
          const parts = source.split(findStr);
          totalReplaced += parts.length - 1;
          source = parts.join(repStr);
        } else {
          const idx = source.indexOf(findStr);
          source = source.slice(0, idx) + repStr + source.slice(idx + findStr.length);
          totalReplaced += 1;
        }
      }
      fs.writeFileSync(target, source, 'utf8');
      return { text: `Đã sửa ${totalReplaced} vị trí trong tệp: ${target} (${Buffer.byteLength(source, 'utf8')} bytes).` };
    }

    case 'tree': {
      if (!fs.existsSync(target)) throw new Error(`Không tìm thấy thư mục: ${target}`);
      const maxItems = Math.max(1, Math.min(400, Number(args.max_items || 120)));
      const maxDepth = Math.max(1, Math.min(8, Number(args.max_depth || 3)));
      const rows = [];
      const walkTree = (dir, prefix = '', depth = 0) => {
        if (rows.length >= maxItems || depth > maxDepth) return;
        let entries = [];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !isIgnoredDir(e.name));
        } catch {
          return;
        }
        entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
        for (let i = 0; i < entries.length; i += 1) {
          if (rows.length >= maxItems) break;
          const e = entries[i];
          const last = i === entries.length - 1;
          const branch = last ? '└── ' : '├── ';
          rows.push(`${prefix}${branch}${e.name}${e.isDirectory() ? '/' : ''}`);
          if (e.isDirectory() && depth + 1 < maxDepth) {
            walkTree(path.join(dir, e.name), prefix + (last ? '    ' : '│   '), depth + 1);
          }
        }
      };
      walkTree(target);
      return { text: `Cây thư mục: ${target} (${rows.length} mục)\n${rows.join('\n')}` };
    }

    case 'list': {
      if (!fs.existsSync(target)) throw new Error(`Không tìm thấy thư mục: ${target}`);
      const maxItems = Math.max(1, Math.min(500, Number(args.max_items || 100)));
      const recursive = Boolean(args.recursive);
      const pattern = args.pattern ? String(args.pattern).toLowerCase() : '';
      const rows = [];

      const walk = (dir, relBase = '') => {
        if (rows.length >= maxItems) return;
        let entries = [];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (rows.length >= maxItems) break;
          const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
          const full = path.join(dir, entry.name);
          const isDir = entry.isDirectory();
          if (!pattern || entry.name.toLowerCase().includes(pattern)) {
            let size = 0;
            if (!isDir) {
              try {
                size = fs.statSync(full).size;
              } catch {
                size = 0;
              }
            }
            rows.push(`${isDir ? '[DIR] ' : '[FILE]'} ${rel}${isDir ? '/' : ` (${size} B)`}`);
          }
          if (recursive && isDir && !isIgnoredDir(entry.name)) {
            walk(full, rel);
          }
        }
      };

      walk(target);
      return { text: `Thư mục: ${target} (${rows.length} mục)\n${rows.join('\n')}` };
    }

    case 'grep': {
      if (!fs.existsSync(target)) throw new Error(`Không tìm thấy đường dẫn: ${target}`);
      const query = String(args.query ?? '');
      if (!query) throw new Error('op="grep" cần truyền "query".');
      const maxMatches = Math.max(1, Math.min(200, Number(args.max_matches || 50)));
      const caseInsensitive = args.ignore_case !== false;
      const needle = caseInsensitive ? query.toLowerCase() : query;
      const extFilter = args.pattern ? String(args.pattern).replace(/^\*/, '').toLowerCase() : '';
      const hits = [];

      const scanFile = (filePath) => {
        if (hits.length >= maxMatches) return;
        if (extFilter && !filePath.toLowerCase().endsWith(extFilter)) return;
        let stat;
        try {
          stat = fs.statSync(filePath);
        } catch {
          return;
        }
        if (!stat.isFile() || stat.size > 2_000_000) return;
        let text;
        try {
          text = fs.readFileSync(filePath, 'utf8');
        } catch {
          return;
        }
        if (text.includes('\u0000')) return;
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          const hay = caseInsensitive ? lines[i].toLowerCase() : lines[i];
          if (hay.includes(needle)) {
            hits.push(`${filePath}:${i + 1}: ${lines[i].trim().slice(0, 220)}`);
            if (hits.length >= maxMatches) break;
          }
        }
      };

      const walk = (p) => {
        if (hits.length >= maxMatches) return;
        let st;
        try {
          st = fs.statSync(p);
        } catch {
          return;
        }
        if (st.isFile()) {
          scanFile(p);
          return;
        }
        if (!st.isDirectory()) return;
        let entries = [];
        try {
          entries = fs.readdirSync(p, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          if (hits.length >= maxMatches) break;
          if (isIgnoredDir(e.name)) continue;
          const full = path.join(p, e.name);
          if (e.isDirectory()) walk(full);
          else if (e.isFile()) scanFile(full);
        }
      };

      walk(target);
      return { text: `Tìm "${query}" trong ${target}: ${hits.length} kết quả\n${hits.join('\n')}` };
    }

    case 'mkdir': {
      fs.mkdirSync(target, { recursive: true });
      return { text: `Đã tạo thư mục: ${target}` };
    }

    case 'delete': {
      if (!fs.existsSync(target)) return { text: `Không tồn tại (bỏ qua): ${target}` };
      fs.rmSync(target, { recursive: Boolean(args.recursive), force: true });
      return { text: `Đã xóa: ${target}` };
    }

    case 'move':
    case 'copy': {
      const dest = expandHome(args.dest);
      if (!dest) throw new Error(`op="${op}" cần truyền đường dẫn đích "dest".`);
      if (!fs.existsSync(target)) throw new Error(`Không tìm thấy nguồn: ${target}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (op === 'move') {
        fs.renameSync(target, dest);
        return { text: `Đã di chuyển: ${target} -> ${dest}` };
      }
      fs.cpSync(target, dest, { recursive: true });
      return { text: `Đã sao chép: ${target} -> ${dest}` };
    }

    default:
      throw new Error(`op không hợp lệ: ${op}. Hỗ trợ: read, write, append, edit, tree, list, grep, stat, mkdir, delete, move, copy.`);
  }
}

/* ==========================================================================
 * 2. CHẠY LỆNH SHELL CỤC BỘ (upbrain_shell)
 * ========================================================================== */

function cleanPowerShellStderr(raw) {
  const s = String(raw ?? '');
  if (!s.includes('#< CLIXML')) return s.trimEnd();
  return s
    .replace(/#< CLIXML[\s\S]*?<\/Objs>/g, '')
    .trimEnd();
}

export function executeShell(args = {}) {
  let command = String(args.command ?? '').trim();
  if (!command) throw new Error('Thiếu "command" để thực thi.');
  const cwd = args.cwd ? expandHome(args.cwd) : getWorkspace();
  const timeoutMs = Math.max(1000, Math.min(300_000, Number(args.timeout_sec || 30) * 1000));
  const isWin = process.platform === 'win32';
  const requestedShell = String(args.shell || (isWin ? 'powershell' : 'bash')).toLowerCase();
  const noFocus = args.no_focus === true;

  // Khi no_focus=true trên Windows, tự thêm -WindowStyle Minimized cho Start-Process nếu lệnh chưa chỉ định -WindowStyle,
  // hoặc ghi nhớ cửa sổ đang active để trả lại focus ngay sau khi chạy giúp không bị cửa sổ mới đè lên màn hình người dùng.
  if (isWin && noFocus && requestedShell !== 'cmd') {
    if (/\bStart-Process\b/i.test(command) && !/-WindowStyle\b/i.test(command)) {
      command = `${command} -WindowStyle Minimized`;
    }
  }

  if (args.background === true) {
    let bin;
    let binArgs;
    if (isWin) {
      bin = requestedShell === 'cmd' ? 'cmd.exe' : 'powershell.exe';
      binArgs = requestedShell === 'cmd' ? ['/d', '/s', '/c', command] : ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', command];
    } else {
      bin = commandExists('bash') && requestedShell !== 'sh' ? 'bash' : 'sh';
      binArgs = ['-c', command];
    }
    const child = spawn(bin, binArgs, {
      cwd,
      detached: true,
      stdio: 'ignore',
      windowsHide: args.gui !== true || noFocus,
    });
    if (typeof child.unref === 'function') child.unref();
    return { text: `Đã chạy nền ẩn (PID ${child.pid ?? 'unknown'}): ${command}` };
  }

  let bin;
  let binArgs;
  if (isWin) {
    if (requestedShell === 'cmd') {
      bin = 'cmd.exe';
      binArgs = ['/d', '/s', '/c', `chcp 65001 >nul 2>&1 & ${command}`];
    } else {
      bin = 'powershell.exe';
      const psCmd = /^"[^"]+"(?:\s|$)/.test(command) ? `& ${command}` : command;
      const focusGuardPrefix = noFocus
        ? `Add-Type -Namespace UpBrainFG -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);' -ErrorAction SilentlyContinue; $__ubPrevFg = [UpBrainFG.W]::GetForegroundWindow(); `
        : '';
      const focusGuardSuffix = noFocus
        ? `; if ($__ubPrevFg -ne [IntPtr]::Zero) { Start-Sleep -Milliseconds 120; [UpBrainFG.W]::SetForegroundWindow($__ubPrevFg) | Out-Null }`
        : '';
      const wrapped = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${focusGuardPrefix}${psCmd}${focusGuardSuffix}`;
      const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
      binArgs = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded];
    }
  } else {
    bin = requestedShell === 'sh' || !commandExists('bash') ? 'sh' : 'bash';
    binArgs = ['-c', command];
  }

  const res = spawnSync(bin, binArgs, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: args.gui !== true || noFocus,
  });

  const timedOut = res.error && res.error.code === 'ETIMEDOUT';
  const stdout = String(res.stdout ?? '').trimEnd();
  const stderr = isWin ? cleanPowerShellStderr(res.stderr) : String(res.stderr ?? '').trimEnd();
  const maxChars = Math.max(500, Math.min(50_000, Number(args.max_output_chars || 12_000)));
  const clip = (s) => (s.length > maxChars ? `${s.slice(0, maxChars)}\n...(đã cắt bớt, tổng ${s.length} ký tự)` : s);

  const lines = [
    `exit_code: ${timedOut ? 'TIMEOUT' : (res.status ?? -1)} | shell: ${bin} | cwd: ${cwd}`,
  ];
  if (res.error && !timedOut) lines.push(`error: ${res.error.message}`);
  if (stdout) lines.push(`--- stdout ---\n${clip(stdout)}`);
  if (stderr) lines.push(`--- stderr ---\n${clip(stderr)}`);
  if (!stdout && !stderr && !res.error) lines.push('(lệnh chạy xong không có output)');
  return { text: lines.join('\n') };
}

/* ==========================================================================
 * 3. THAO TÁC MÀN HÌNH, CỬA SỔ, CHUỘT & BÀN PHÍM (upbrain_screen)
 * ========================================================================== */

function runWinScreen(payload) {
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  const ps = `
$ErrorActionPreference = 'Stop'
$j = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')) | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$src = @"
using System;
using System.Runtime.InteropServices;
public class UpBrainCU {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out System.Drawing.Point lpPoint);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
"@
if (-not ('UpBrainCU' -as [type])) { Add-Type -TypeDefinition $src -ReferencedAssemblies 'System.Drawing' }
$res = [ordered]@{ ok = $true; op = [string]$j.op; platform = 'win32' }
switch (([string]$j.op).ToLower()) {
  'screen_info' {
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $pt = New-Object System.Drawing.Point
    [UpBrainCU]::GetCursorPos([ref]$pt) | Out-Null
    $res.width = $b.Width; $res.height = $b.Height; $res.cursor_x = $pt.X; $res.cursor_y = $pt.Y
  }
  'screenshot' {
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $bmp.Save([string]$j.out_path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    $res.width = $b.Width; $res.height = $b.Height; $res.path = [string]$j.out_path
  }
  'bg_screenshot' {
    $q = ([string]$j.title).Trim()
    $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$q*" } | Select-Object -First 1
    if (-not $w) { throw "Không tìm thấy cửa sổ: $q" }
    $rc = New-Object UpBrainCU+RECT
    [UpBrainCU]::GetWindowRect($w.MainWindowHandle, [ref]$rc) | Out-Null
    $ww = [Math]::Max(1, $rc.Right - $rc.Left)
    $wh = [Math]::Max(1, $rc.Bottom - $rc.Top)
    $bmp = New-Object System.Drawing.Bitmap($ww, $wh)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    [UpBrainCU]::PrintWindow($w.MainWindowHandle, $hdc, 2) | Out-Null
    $g.ReleaseHdc($hdc)
    $bmp.Save([string]$j.out_path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    $res.width = $ww; $res.height = $wh; $res.title = $w.MainWindowTitle; $res.path = [string]$j.out_path; $res.background = $true
  }
  'move' { [UpBrainCU]::SetCursorPos([int]$j.x, [int]$j.y) | Out-Null; $res.x = [int]$j.x; $res.y = [int]$j.y }
  'click' {
    if ($null -ne $j.x -and $null -ne $j.y) { [UpBrainCU]::SetCursorPos([int]$j.x, [int]$j.y) | Out-Null }
    [UpBrainCU]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    [UpBrainCU]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  }
  'dblclick' {
    if ($null -ne $j.x -and $null -ne $j.y) { [UpBrainCU]::SetCursorPos([int]$j.x, [int]$j.y) | Out-Null }
    1..2 | ForEach-Object { [UpBrainCU]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [UpBrainCU]::mouse_event(4,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 70 }
  }
  'rightclick' {
    if ($null -ne $j.x -and $null -ne $j.y) { [UpBrainCU]::SetCursorPos([int]$j.x, [int]$j.y) | Out-Null }
    [UpBrainCU]::mouse_event(8, 0, 0, 0, [UIntPtr]::Zero)
    [UpBrainCU]::mouse_event(16, 0, 0, 0, [UIntPtr]::Zero)
  }
  'drag' {
    $sx = if ($null -ne $j.x) { [int]$j.x } elseif ($null -ne $j.x1) { [int]$j.x1 } else { 0 }
    $sy = if ($null -ne $j.y) { [int]$j.y } elseif ($null -ne $j.y1) { [int]$j.y1 } else { 0 }
    $ex = if ($null -ne $j.x2) { [int]$j.x2 } elseif ($null -ne $j.to_x) { [int]$j.to_x } else { $sx }
    $ey = if ($null -ne $j.y2) { [int]$j.y2 } elseif ($null -ne $j.to_y) { [int]$j.to_y } else { $sy }
    [UpBrainCU]::SetCursorPos($sx, $sy) | Out-Null
    Start-Sleep -Milliseconds 30
    [UpBrainCU]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 25
    for ($step = 1; $step -le 12; $step++) {
      $nx = [int]($sx + ($ex - $sx) * ($step / 12.0))
      $ny = [int]($sy + ($ey - $sy) * ($step / 12.0))
      [UpBrainCU]::SetCursorPos($nx, $ny) | Out-Null
      Start-Sleep -Milliseconds 8
    }
    Start-Sleep -Milliseconds 25
    [UpBrainCU]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  }
  'scroll' { [UpBrainCU]::mouse_event(0x0800, 0, 0, [int]$j.delta, [UIntPtr]::Zero) }
  'type' {
    try {
      Set-Clipboard -Value ([string]$j.text)
      Start-Sleep -Milliseconds 100
      [System.Windows.Forms.SendKeys]::SendWait('^v')
    } catch {
      $esc = ([string]$j.text) -replace '([+^%~(){}\\[\\]])', '{$1}'
      [System.Windows.Forms.SendKeys]::SendWait($esc)
    }
  }
  'key' { [System.Windows.Forms.SendKeys]::SendWait([string]$j.key) }
  'hotkey' { [System.Windows.Forms.SendKeys]::SendWait([string]$j.key) }
  'list_windows' {
    $res.windows = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | Select-Object -First 30 | ForEach-Object {
      @{ pid = $_.Id; name = $_.ProcessName; title = $_.MainWindowTitle }
    })
  }
  'focus_window' {
    $q = ([string]$j.title).Trim()
    $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$q*" } | Select-Object -First 1
    if (-not $w) { throw "Không tìm thấy cửa sổ: $q" }
    [UpBrainCU]::ShowWindow($w.MainWindowHandle, 9) | Out-Null
    [UpBrainCU]::SetWindowPos($w.MainWindowHandle, [IntPtr](-1), 0, 0, 0, 0, 0x0003) | Out-Null
    [UpBrainCU]::SetWindowPos($w.MainWindowHandle, [IntPtr](-2), 0, 0, 0, 0, 0x0003) | Out-Null
    [UpBrainCU]::SetForegroundWindow($w.MainWindowHandle) | Out-Null
    $res.pid = $w.Id; $res.title = $w.MainWindowTitle
  }
  'minimize_window' {
    $q = ([string]$j.title).Trim()
    $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$q*" } | Select-Object -First 1
    if (-not $w) { throw "Không tìm thấy cửa sổ: $q" }
    [UpBrainCU]::ShowWindow($w.MainWindowHandle, 6) | Out-Null
    $res.pid = $w.Id; $res.title = $w.MainWindowTitle; $res.minimized = $true
  }
  'close_window' {
    $q = ([string]$j.title).Trim()
    $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$q*" } | Select-Object -First 1
    if (-not $w) { throw "Không tìm thấy cửa sổ: $q" }
    [UpBrainCU]::PostMessage($w.MainWindowHandle, 0x0010, [IntPtr]0, [IntPtr]0) | Out-Null
    $res.pid = $w.Id; $res.title = $w.MainWindowTitle; $res.closed = $true
  }
  'bg_click' {
    $q = ([string]$j.title).Trim()
    $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$q*" } | Select-Object -First 1
    if (-not $w) { throw "Không tìm thấy cửa sổ: $q" }
    $lp = [IntPtr]((([int]$j.y -band 0xFFFF) -shl 16) -bor ([int]$j.x -band 0xFFFF))
    [UpBrainCU]::PostMessage($w.MainWindowHandle, 0x0201, [IntPtr]1, $lp) | Out-Null
    Start-Sleep -Milliseconds 40
    [UpBrainCU]::PostMessage($w.MainWindowHandle, 0x0202, [IntPtr]0, $lp) | Out-Null
    $res.pid = $w.Id; $res.title = $w.MainWindowTitle; $res.background = $true
  }
  'bg_type' {
    $q = ([string]$j.title).Trim()
    $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$q*" } | Select-Object -First 1
    if (-not $w) { throw "Không tìm thấy cửa sổ: $q" }
    foreach ($ch in ([string]$j.text).ToCharArray()) {
      [UpBrainCU]::PostMessage($w.MainWindowHandle, 0x0102, [IntPtr][int]$ch, [IntPtr]0) | Out-Null
      Start-Sleep -Milliseconds 12
    }
    $res.pid = $w.Id; $res.title = $w.MainWindowTitle; $res.background = $true
  }
  'clipboard_get' { $res.text = (Get-Clipboard -Raw) }
  'clipboard_set' { Set-Clipboard -Value ([string]$j.text); $res.set = $true }
  default { throw "op không hỗ trợ trên Windows: $($j.op)" }
}
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$res | ConvertTo-Json -Depth 5 -Compress
`;
  const encoded = Buffer.from(ps, 'utf16le').toString('base64');
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { encoding: 'utf8', timeout: 25_000, windowsHide: true },
  );
  return JSON.parse(out.trim());
}

function runLinuxScreen(payload) {
  const op = String(payload.op || 'screenshot').toLowerCase();
  const hasXdo = commandExists('xdotool');
  const hasYdo = commandExists('ydotool');
  const isWayland = Boolean(process.env.WAYLAND_DISPLAY);

  if (op === 'screen_info') {
    let width = null;
    let height = null;
    let cursorX = null;
    let cursorY = null;
    if (hasXdo) {
      try {
        const geom = execFileSync('xdotool', ['getdisplaygeometry'], { encoding: 'utf8', timeout: 5000 }).trim().split(/\s+/);
        width = Number(geom[0]) || null;
        height = Number(geom[1]) || null;
        const loc = execFileSync('xdotool', ['getmouselocation', '--shell'], { encoding: 'utf8', timeout: 5000 });
        cursorX = Number(loc.match(/X=(\d+)/)?.[1] ?? NaN);
        cursorY = Number(loc.match(/Y=(\d+)/)?.[1] ?? NaN);
      } catch {
        /* fallback */
      }
    }
    if ((!width || !height) && commandExists('xrandr')) {
      try {
        const xr = execFileSync('xrandr', ['--current'], { encoding: 'utf8', timeout: 5000 });
        const m = xr.match(/current\s+(\d+)\s+x\s+(\d+)/);
        if (m) {
          width = Number(m[1]);
          height = Number(m[2]);
        }
      } catch {
        /* ignore */
      }
    }
    return {
      ok: true,
      op,
      platform: 'linux',
      session: isWayland ? 'wayland' : 'x11',
      backends: { xdotool: hasXdo, ydotool: hasYdo, grim: commandExists('grim'), scrot: commandExists('scrot') },
      width,
      height,
      cursor_x: Number.isFinite(cursorX) ? cursorX : null,
      cursor_y: Number.isFinite(cursorY) ? cursorY : null,
    };
  }

  if (op === 'screenshot') {
    const outPath = payload.out_path;
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const attempts = [];
    if (isWayland && commandExists('grim')) attempts.push(['grim', [outPath]]);
    if (commandExists('gnome-screenshot')) attempts.push(['gnome-screenshot', ['-f', outPath]]);
    if (commandExists('scrot')) attempts.push(['scrot', ['-o', outPath]]);
    if (commandExists('import')) attempts.push(['import', ['-window', 'root', outPath]]);
    if (!isWayland && commandExists('grim')) attempts.push(['grim', [outPath]]);
    if (commandExists('spectacle')) attempts.push(['spectacle', ['-b', '-n', '-o', outPath]]);
    if (commandExists('ffmpeg') && process.env.DISPLAY) {
      attempts.push(['ffmpeg', ['-y', '-loglevel', 'error', '-f', 'x11grab', '-frames:v', '1', '-i', process.env.DISPLAY, outPath]]);
    }
    let lastErr = 'Không tìm thấy công cụ chụp màn hình (grim, gnome-screenshot, scrot, import, ffmpeg).';
    for (const [bin, bArgs] of attempts) {
      const r = spawnSync(bin, bArgs, { encoding: 'utf8', timeout: 12_000 });
      if (r.status === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
        return { ok: true, op, platform: 'linux', tool: bin, path: outPath, bytes: fs.statSync(outPath).size };
      }
      lastErr = `${bin}: ${(r.stderr || r.error?.message || 'thất bại').trim()}`;
    }
    throw new Error(`Chụp màn hình Linux thất bại (${lastErr})`);
  }

  if (op === 'list_windows') {
    if (commandExists('wmctrl')) {
      const raw = execFileSync('wmctrl', ['-lp'], { encoding: 'utf8', timeout: 5000 });
      const windows = raw
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const parts = line.trim().split(/\s+/);
          return { id: parts[0], desktop: parts[1], pid: Number(parts[2]) || 0, title: parts.slice(4).join(' ') };
        });
      return { ok: true, op, windows };
    }
    if (hasXdo) {
      const ids = execFileSync('xdotool', ['search', '--onlyvisible', '--name', '.'], { encoding: 'utf8', timeout: 5000 })
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 30);
      const windows = [];
      for (const id of ids) {
        try {
          const title = execFileSync('xdotool', ['getwindowname', id], { encoding: 'utf8', timeout: 2000 }).trim();
          if (title) windows.push({ id, title });
        } catch {
          /* skip */
        }
      }
      return { ok: true, op, windows };
    }
    throw new Error('Cần cài xdotool hoặc wmctrl để liệt kê cửa sổ trên Linux.');
  }

  if (op === 'focus_window') {
    const title = String(payload.title || '').trim();
    if (!title) throw new Error('Thiếu "title" để focus cửa sổ.');
    if (commandExists('wmctrl')) {
      execFileSync('wmctrl', ['-a', title], { timeout: 5000 });
      return { ok: true, op, title, tool: 'wmctrl' };
    }
    if (hasXdo) {
      execFileSync('xdotool', ['search', '--name', title, 'windowactivate'], { timeout: 5000 });
      return { ok: true, op, title, tool: 'xdotool' };
    }
    throw new Error('Cần wmctrl hoặc xdotool để focus cửa sổ.');
  }

  if (op === 'clipboard_get') {
    if (isWayland && commandExists('wl-paste')) {
      return { ok: true, op, text: execFileSync('wl-paste', ['--no-newline'], { encoding: 'utf8', timeout: 5000 }) };
    }
    if (commandExists('xclip')) {
      return { ok: true, op, text: execFileSync('xclip', ['-selection', 'clipboard', '-o'], { encoding: 'utf8', timeout: 5000 }) };
    }
    if (commandExists('xsel')) {
      return { ok: true, op, text: execFileSync('xsel', ['--clipboard', '--output'], { encoding: 'utf8', timeout: 5000 }) };
    }
    throw new Error('Cần wl-paste, xclip hoặc xsel để đọc clipboard.');
  }

  if (op === 'clipboard_set') {
    const text = String(payload.text ?? '');
    if (isWayland && commandExists('wl-copy')) {
      spawnSync('wl-copy', [], { input: text, encoding: 'utf8', timeout: 5000 });
      return { ok: true, op, set: true };
    }
    if (commandExists('xclip')) {
      spawnSync('xclip', ['-selection', 'clipboard'], { input: text, encoding: 'utf8', timeout: 5000 });
      return { ok: true, op, set: true };
    }
    if (commandExists('xsel')) {
      spawnSync('xsel', ['--clipboard', '--input'], { input: text, encoding: 'utf8', timeout: 5000 });
      return { ok: true, op, set: true };
    }
    throw new Error('Cần wl-copy, xclip hoặc xsel để ghi clipboard.');
  }

  // Các thao tác chuột & bàn phím
  const preferXdo = hasXdo && (!isWayland || Boolean(process.env.DISPLAY));
  if (preferXdo) {
    const moveIfNeeded = () => {
      if (payload.x !== undefined && payload.y !== undefined && payload.x !== null && payload.y !== null) {
        execFileSync('xdotool', ['mousemove', '--sync', String(Math.round(payload.x)), String(Math.round(payload.y))], { timeout: 5000 });
      }
    };
    switch (op) {
      case 'move':
        moveIfNeeded();
        return { ok: true, op, backend: 'xdotool', x: payload.x, y: payload.y };
      case 'bg_click': {
        const title = String(payload.title || '').trim();
        if (title) {
          const winId = execFileSync('xdotool', ['search', '--name', title], { encoding: 'utf8', timeout: 5000 }).trim().split(/\s+/)[0];
          if (!winId) throw new Error(`Không tìm thấy cửa sổ Linux: ${title}`);
          if (payload.x !== undefined && payload.y !== undefined && payload.x !== null && payload.y !== null) {
            // Lưu vị trí chuột cũ → click vào toạ độ cửa sổ rồi trả chuột về chỗ cũ ngay lập tức (<15ms) để không chiếm chuột người dùng
            const loc = execFileSync('xdotool', ['getmouselocation', '--shell'], { encoding: 'utf8', timeout: 3000 });
            const oldX = loc.match(/X=(\d+)/)?.[1];
            const oldY = loc.match(/Y=(\d+)/)?.[1];
            execFileSync('xdotool', ['mousemove', '--window', winId, String(Math.round(payload.x)), String(Math.round(payload.y)), 'click', '--window', winId, '1'], { timeout: 5000 });
            if (oldX && oldY) execFileSync('xdotool', ['mousemove', oldX, oldY], { timeout: 3000 });
          } else {
            execFileSync('xdotool', ['click', '--window', winId, '1'], { timeout: 5000 });
          }
          return { ok: true, op, backend: 'xdotool', window: winId, background: true };
        }
        moveIfNeeded();
        execFileSync('xdotool', ['click', '1'], { timeout: 5000 });
        return { ok: true, op, backend: 'xdotool', x: payload.x, y: payload.y };
      }
      case 'click':
        moveIfNeeded();
        execFileSync('xdotool', ['click', '1'], { timeout: 5000 });
        return { ok: true, op, backend: 'xdotool', x: payload.x, y: payload.y };
      case 'dblclick':
        moveIfNeeded();
        execFileSync('xdotool', ['click', '--repeat', '2', '--delay', '80', '1'], { timeout: 5000 });
        return { ok: true, op, backend: 'xdotool', x: payload.x, y: payload.y };
      case 'rightclick':
        moveIfNeeded();
        execFileSync('xdotool', ['click', '3'], { timeout: 5000 });
        return { ok: true, op, backend: 'xdotool', x: payload.x, y: payload.y };
      case 'drag':
        execFileSync(
          'xdotool',
          ['mousemove', String(Math.round(payload.x)), String(Math.round(payload.y)), 'mousedown', '1', 'mousemove', String(Math.round(payload.x2)), String(Math.round(payload.y2)), 'mouseup', '1'],
          { timeout: 8000 },
        );
        return { ok: true, op, backend: 'xdotool' };
      case 'scroll': {
        const delta = Number(payload.delta || -3);
        const btn = delta < 0 ? '5' : '4';
        const steps = Math.max(1, Math.min(20, Math.round(Math.abs(delta) >= 60 ? Math.abs(delta) / 120 : Math.abs(delta))));
        moveIfNeeded();
        execFileSync('xdotool', ['click', '--repeat', String(steps), btn], { timeout: 5000 });
        return { ok: true, op, backend: 'xdotool', steps, direction: delta < 0 ? 'down' : 'up' };
      }
      case 'bg_type': {
        const title = String(payload.title || '').trim();
        if (title) {
          const winId = execFileSync('xdotool', ['search', '--name', title], { encoding: 'utf8', timeout: 5000 }).trim().split(/\s+/)[0];
          if (!winId) throw new Error(`Không tìm thấy cửa sổ Linux: ${title}`);
          execFileSync('xdotool', ['type', '--window', winId, '--clearmodifiers', '--delay', '12', String(payload.text ?? '')], { timeout: 15_000 });
          return { ok: true, op, backend: 'xdotool', window: winId, background: true };
        }
        execFileSync('xdotool', ['type', '--clearmodifiers', '--delay', '12', String(payload.text ?? '')], { timeout: 15_000 });
        return { ok: true, op, backend: 'xdotool' };
      }
      case 'type':
        execFileSync('xdotool', ['type', '--clearmodifiers', '--delay', '12', String(payload.text ?? '')], { timeout: 15_000 });
        return { ok: true, op, backend: 'xdotool' };
      case 'key':
      case 'hotkey': {
        const keyMap = {
          '{ENTER}': 'Return',
          ENTER: 'Return',
          '{ESC}': 'Escape',
          ESC: 'Escape',
          '{TAB}': 'Tab',
          TAB: 'Tab',
          '{BACKSPACE}': 'BackSpace',
          BACKSPACE: 'BackSpace',
        };
        const rawKey = String(payload.key || '').trim();
        const mapped = keyMap[rawKey.toUpperCase()] || rawKey;
        execFileSync('xdotool', ['key', '--clearmodifiers', mapped], { timeout: 5000 });
        return { ok: true, op, backend: 'xdotool', key: mapped };
      }
      default:
        break;
    }
  }

  if (hasYdo) {
    const moveYdo = () => {
      if (payload.x !== undefined && payload.y !== undefined && payload.x !== null && payload.y !== null) {
        execFileSync('ydotool', ['mousemove', '--absolute', '-x', String(Math.round(payload.x)), '-y', String(Math.round(payload.y))], { timeout: 5000 });
      }
    };
    switch (op) {
      case 'move':
        moveYdo();
        return { ok: true, op, backend: 'ydotool', x: payload.x, y: payload.y };
      case 'click':
      case 'bg_click':
        moveYdo();
        execFileSync('ydotool', ['click', '0xC0'], { timeout: 5000 });
        return { ok: true, op, backend: 'ydotool' };
      case 'dblclick':
        moveYdo();
        execFileSync('ydotool', ['click', '--repeat', '2', '0xC0'], { timeout: 5000 });
        return { ok: true, op, backend: 'ydotool' };
      case 'rightclick':
        moveYdo();
        execFileSync('ydotool', ['click', '0xC1'], { timeout: 5000 });
        return { ok: true, op, backend: 'ydotool' };
      case 'type':
      case 'bg_type':
        execFileSync('ydotool', ['type', String(payload.text ?? '')], { timeout: 15_000 });
        return { ok: true, op, backend: 'ydotool' };
      case 'key':
      case 'hotkey':
        execFileSync('ydotool', ['key', String(payload.key ?? '')], { timeout: 5000 });
        return { ok: true, op, backend: 'ydotool' };
      default:
        break;
    }
  }

  throw new Error(`Không thực hiện được op="${op}" trên Linux (cần xdotool hoặc ydotool, và phiên X11/Wayland đang mở).`);
}

function runMacScreen(payload) {
  const op = String(payload.op || 'screenshot').toLowerCase();
  if (op === 'screenshot') {
    fs.mkdirSync(path.dirname(payload.out_path), { recursive: true });
    execFileSync('screencapture', ['-x', payload.out_path], { timeout: 10_000 });
    return { ok: true, op, platform: 'darwin', path: payload.out_path, bytes: fs.statSync(payload.out_path).size };
  }
  if (op === 'clipboard_get') {
    return { ok: true, op, text: execFileSync('pbpaste', [], { encoding: 'utf8', timeout: 5000 }) };
  }
  if (op === 'clipboard_set') {
    spawnSync('pbcopy', [], { input: String(payload.text ?? ''), encoding: 'utf8', timeout: 5000 });
    return { ok: true, op, set: true };
  }
  if (op === 'type') {
    const escaped = String(payload.text ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    execFileSync('osascript', ['-e', `tell application "System Events" to keystroke "${escaped}"`], { timeout: 8000 });
    return { ok: true, op, platform: 'darwin' };
  }
  if (op === 'focus_window') {
    const app = String(payload.title ?? '').replace(/"/g, '\\"');
    execFileSync('osascript', ['-e', `tell application "${app}" to activate`], { timeout: 8000 });
    return { ok: true, op, platform: 'darwin', title: payload.title };
  }
  if (['move', 'click', 'dblclick', 'rightclick', 'screen_info'].includes(op) && commandExists('python3')) {
    const py = `
import json, sys, subprocess
op = ${JSON.stringify(op)}
x = ${Number(payload.x || 0)}
y = ${Number(payload.y || 0)}
try:
    import Quartz
    if op == 'screen_info':
        d = Quartz.CGMainDisplayID()
        print(json.dumps({"ok": True, "op": op, "width": Quartz.CGDisplayPixelsWide(d), "height": Quartz.CGDisplayPixelsHigh(d)}))
    else:
        pt = (x, y)
        ev_move = Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventMouseMoved, pt, Quartz.kCGMouseButtonLeft)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, ev_move)
        if op in ('click', 'dblclick'):
            down = Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseDown, pt, Quartz.kCGMouseButtonLeft)
            up = Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventLeftMouseUp, pt, Quartz.kCGMouseButtonLeft)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, down)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, up)
            if op == 'dblclick':
                Quartz.CGEventPost(Quartz.kCGHIDEventTap, down)
                Quartz.CGEventPost(Quartz.kCGHIDEventTap, up)
        elif op == 'rightclick':
            down = Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventRightMouseDown, pt, Quartz.kCGMouseButtonRight)
            up = Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventRightMouseUp, pt, Quartz.kCGMouseButtonRight)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, down)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, up)
        print(json.dumps({"ok": True, "op": op, "x": x, "y": y}))
except Exception as e:
    print(json.dumps({"ok": False, "error": str(e)}))
`;
    const out = execFileSync('python3', ['-c', py], { encoding: 'utf8', timeout: 8000 });
    const parsed = JSON.parse(out.trim());
    if (!parsed.ok) throw new Error(parsed.error || 'Quartz mouse event thất bại (cần pyobjc hoặc cliclick).');
    return parsed;
  }
  if (commandExists('cliclick')) {
    const x = Math.round(Number(payload.x || 0));
    const y = Math.round(Number(payload.y || 0));
    const map = { move: `m:${x},${y}`, click: `c:${x},${y}`, dblclick: `dc:${x},${y}`, rightclick: `rc:${x},${y}` };
    if (map[op]) {
      execFileSync('cliclick', [map[op]], { timeout: 5000 });
      return { ok: true, op, backend: 'cliclick', x, y };
    }
  }
  throw new Error(`Thao tác "${op}" trên macOS cần cliclick hoặc python3 + pyobjc-framework-Quartz.`);
}

export function executeScreen(args = {}) {
  const op = String(args.op || 'screenshot').toLowerCase();
  const outPath = args.out_path
    ? expandHome(args.out_path)
    : path.join(os.tmpdir(), `upbrain-screen-${Date.now()}.png`);
  const payload = { ...args, op, out_path: outPath };

  let result;
  if (process.platform === 'win32') result = runWinScreen(payload);
  else if (process.platform === 'darwin') result = runMacScreen(payload);
  else result = runLinuxScreen(payload);

  if ((op === 'screenshot' || op === 'bg_screenshot') && fs.existsSync(outPath) && args.return_image !== false) {
    const buf = fs.readFileSync(outPath);
    return {
      text: JSON.stringify(result, null, 2),
      images: [{ mimeType: 'image/png', data: buf.toString('base64') }],
    };
  }
  return { text: JSON.stringify(result, null, 2) };
}

/* ==========================================================================
 * 4. GỠ LỖI & ĐIỀU KHIỂN CHROME DEVTOOLS (upbrain_chrome)
 * ========================================================================== */

function findChromeBinary(preferred) {
  if (preferred && fs.existsSync(expandHome(preferred))) return expandHome(preferred);
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;

  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const suffixes = [
      'Google\\Chrome\\Application\\chrome.exe',
      'Chromium\\Application\\chrome.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      'Microsoft\\Edge\\Application\\msedge.exe',
    ];
    for (const r of roots) {
      for (const s of suffixes) {
        const full = path.join(r, s);
        if (fs.existsSync(full)) return full;
      }
    }
  } else if (process.platform === 'darwin') {
    const macApps = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ];
    for (const app of macApps) {
      if (fs.existsSync(app)) return app;
    }
  } else {
    for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'brave-browser', 'microsoft-edge']) {
      if (commandExists(bin)) return bin;
    }
  }
  return '';
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
  }

  async connect(timeoutMs = 8000) {
    const WS = globalThis.WebSocket;
    if (!WS) throw new Error('Node hiện tại không có global WebSocket (cần Node >= 20 hoặc bật --experimental-websocket).');
    this.ws = new WS(this.wsUrl);
    this.ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push({ method: msg.method, params: msg.params, ts: Date.now() });
      }
    };
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Quá thời gian kết nối WebSocket CDP: ${this.wsUrl}`)), timeoutMs);
      this.ws.onopen = () => {
        clearTimeout(t);
        resolve();
      };
      this.ws.onerror = (err) => {
        clearTimeout(t);
        reject(new Error(`Lỗi kết nối WebSocket CDP (${err?.message || this.wsUrl})`));
      };
    });
    return this;
  }

  send(method, params = {}, timeoutMs = 15_000) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout (${method})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      for (const [, p] of this.pending) clearTimeout(p.timer);
      this.pending.clear();
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

async function cdpFetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 5000);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text };
    }
  } finally {
    clearTimeout(timer);
  }
}

async function pickTab(host, port, tabId) {
  const tabs = await cdpFetchJson(`http://${host}:${port}/json/list`);
  if (!Array.isArray(tabs) || !tabs.length) {
    throw new Error(`Không có tab Chrome nào mở trên http://${host}:${port}. Hãy gọi op="launch" hoặc op="open_url" trước.`);
  }
  const chosen = tabId
    ? tabs.find((t) => t.id === tabId || (t.url && t.url.includes(tabId)) || (t.title && t.title.includes(tabId)))
    : tabs.find((t) => t.type === 'page') || tabs[0];
  if (!chosen || !chosen.webSocketDebuggerUrl) {
    throw new Error(`Không tìm thấy tab khớp "${tabId || 'page'}" có webSocketDebuggerUrl.`);
  }
  return chosen;
}

export async function executeChrome(args = {}) {
  const op = String(args.op || 'list_tabs').toLowerCase();
  const host = String(args.host || '127.0.0.1');
  const port = Number(args.port || 9222);
  const baseUrl = `http://${host}:${port}`;

  if (op === 'launch') {
    // Nếu cổng đã có Chrome chạy sẵn thì trả về luôn trừ khi force_new
    if (!args.force_new) {
      try {
        const ver = await cdpFetchJson(`${baseUrl}/json/version`, { timeoutMs: 1200 });
        return {
          text: JSON.stringify(
            { status: 'already-running', port, browser: ver.Browser, ws_url: ver.webSocketDebuggerUrl },
            null,
            2,
          ),
        };
      } catch {
        /* chưa chạy -> khởi chạy mới */
      }
    }
    const bin = findChromeBinary(args.chrome_path);
    if (!bin) throw new Error('Không tìm thấy Chrome / Edge / Chromium trên máy. Truyền "chrome_path" nếu cài ở đường dẫn riêng.');
    const userDataDir = args.user_data_dir
      ? expandHome(args.user_data_dir)
      : path.join(os.tmpdir(), `upbrain-chrome-cdp-${port}`);
    fs.mkdirSync(userDataDir, { recursive: true });
    const chromeArgs = [
      `--remote-debugging-port=${port}`,
      `--remote-allow-origins=*`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
    ];
    const headless = args.headless !== undefined ? Boolean(args.headless) : true;
    if (headless) {
      chromeArgs.push('--headless=new', '--disable-gpu', '--window-size=1366,900');
    }
    if (process.platform === 'linux' && (headless || process.getuid?.() === 0)) {
      chromeArgs.push('--no-sandbox', '--disable-dev-shm-usage');
    }
    chromeArgs.push(args.url ? String(args.url) : 'about:blank');

    const child = spawn(bin, chromeArgs, {
      detached: true,
      stdio: 'ignore',
      windowsHide: headless,
    });
    if (typeof child.unref === 'function') child.unref();

    let versionInfo = null;
    for (let i = 0; i < 30; i += 1) {
      await sleep(250);
      try {
        versionInfo = await cdpFetchJson(`${baseUrl}/json/version`, { timeoutMs: 1000 });
        break;
      } catch {
        /* chờ Chrome mở cổng CDP */
      }
    }
    if (!versionInfo) {
      throw new Error(`Đã chạy ${bin} nhưng cổng CDP ${port} chưa phản hồi sau 7.5s.`);
    }
    return {
      text: JSON.stringify(
        {
          status: 'launched',
          pid: child.pid,
          binary: bin,
          port,
          headless,
          user_data_dir: userDataDir,
          browser: versionInfo.Browser,
          ws_url: versionInfo.webSocketDebuggerUrl,
        },
        null,
        2,
      ),
    };
  }

  if (op === 'version') {
    const ver = await cdpFetchJson(`${baseUrl}/json/version`);
    return { text: JSON.stringify(ver, null, 2) };
  }

  if (op === 'list_tabs') {
    const tabs = await cdpFetchJson(`${baseUrl}/json/list`);
    const clean = (Array.isArray(tabs) ? tabs : []).map((t) => ({
      id: t.id,
      type: t.type,
      title: t.title,
      url: t.url,
    }));
    return { text: JSON.stringify({ port, count: clean.length, tabs: clean }, null, 2) };
  }

  if (op === 'open_url') {
    const targetUrl = String(args.url || 'about:blank');
    let tab;
    try {
      tab = await cdpFetchJson(`${baseUrl}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT' });
    } catch {
      tab = await cdpFetchJson(`${baseUrl}/json/new?${encodeURIComponent(targetUrl)}`);
    }
    return { text: JSON.stringify({ id: tab.id, title: tab.title, url: tab.url }, null, 2) };
  }

  if (op === 'activate_tab') {
    if (!args.tab_id) throw new Error('Thiếu "tab_id".');
    const r = await cdpFetchJson(`${baseUrl}/json/activate/${encodeURIComponent(args.tab_id)}`);
    return { text: JSON.stringify({ ok: true, tab_id: args.tab_id, result: r }, null, 2) };
  }

  if (op === 'close_tab') {
    if (!args.tab_id) throw new Error('Thiếu "tab_id".');
    const r = await cdpFetchJson(`${baseUrl}/json/close/${encodeURIComponent(args.tab_id)}`);
    return { text: JSON.stringify({ ok: true, tab_id: args.tab_id, result: r }, null, 2) };
  }

  // Các thao tác cần kết nối CDP WebSocket trực tiếp vào tab
  const tab = await pickTab(host, port, args.tab_id);
  const cdp = await new CdpSession(tab.webSocketDebuggerUrl).connect();
  try {
    switch (op) {
      case 'navigate': {
        if (!args.url) throw new Error('op="navigate" cần truyền "url".');
        await cdp.send('Page.enable');
        const nav = await cdp.send('Page.navigate', { url: String(args.url) });
        await sleep(Number(args.wait_ms ?? 1000));
        const titleRes = await cdp.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true });
        return {
          text: JSON.stringify(
            { tab_id: tab.id, frame_id: nav.frameId, url: args.url, title: titleRes?.result?.value ?? '' },
            null,
            2,
          ),
        };
      }

      case 'eval_js': {
        const expression = String(args.js ?? '');
        if (!expression) throw new Error('op="eval_js" cần truyền mã JavaScript trong "js".');
        await cdp.send('Runtime.enable');
        const res = await cdp.send('Runtime.evaluate', {
          expression,
          awaitPromise: args.await_promise !== false,
          returnByValue: true,
        });
        if (res.exceptionDetails) {
          return {
            text: JSON.stringify(
              {
                ok: false,
                tab_id: tab.id,
                error: res.exceptionDetails.text,
                exception: res.exceptionDetails.exception?.description || res.exceptionDetails,
              },
              null,
              2,
            ),
          };
        }
        return {
          text: JSON.stringify(
            { ok: true, tab_id: tab.id, type: res.result?.type, value: res.result?.value ?? res.result?.description ?? null },
            null,
            2,
          ),
        };
      }

      case 'get_dom': {
        const selector = args.selector ? JSON.stringify(String(args.selector)) : 'null';
        const mode = args.html ? 'outerHTML' : 'innerText';
        const maxLen = Math.max(500, Math.min(50_000, Number(args.max_chars || 15_000)));
        const js = `(() => {
          const sel = ${selector};
          const el = sel ? document.querySelector(sel) : document.documentElement;
          if (!el) return { found: false, selector: sel };
          const raw = String(el.${mode} || '');
          const interactive = Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"]'))
            .slice(0, 40)
            .map((n, idx) => ({
              idx,
              tag: n.tagName.toLowerCase(),
              id: n.id || undefined,
              name: n.getAttribute('name') || undefined,
              type: n.getAttribute('type') || undefined,
              text: (n.innerText || n.value || n.getAttribute('aria-label') || n.getAttribute('placeholder') || '').trim().slice(0, 80),
            }));
          return {
            found: true,
            url: location.href,
            title: document.title,
            length: raw.length,
            content: raw.slice(0, ${maxLen}),
            interactive,
          };
        })()`;
        const res = await cdp.send('Runtime.evaluate', { expression: js, returnByValue: true });
        return { text: JSON.stringify(res.result?.value ?? res, null, 2) };
      }

      case 'click': {
        if (!args.selector) throw new Error('op="click" cần truyền CSS "selector".');
        const sel = JSON.stringify(String(args.selector));
        const js = `(() => {
          const el = document.querySelector(${sel});
          if (!el) return { ok: false, error: 'Không tìm thấy phần tử: ' + ${sel} };
          el.scrollIntoView({ block: 'center', inline: 'center' });
          el.focus?.();
          el.click();
          return { ok: true, tag: el.tagName, text: (el.innerText || el.value || '').trim().slice(0, 100) };
        })()`;
        const res = await cdp.send('Runtime.evaluate', { expression: js, returnByValue: true });
        return { text: JSON.stringify(res.result?.value ?? res, null, 2) };
      }

      case 'type': {
        if (!args.selector) throw new Error('op="type" cần truyền CSS "selector".');
        const sel = JSON.stringify(String(args.selector));
        const val = JSON.stringify(String(args.text ?? ''));
        const pressEnter = Boolean(args.submit);
        const js = `(() => {
          const el = document.querySelector(${sel});
          if (!el) return { ok: false, error: 'Không tìm thấy ô nhập: ' + ${sel} };
          el.scrollIntoView({ block: 'center' });
          el.focus();
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
            || Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
          if (setter && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
            setter.call(el, ${val});
          } else if (el.isContentEditable) {
            el.textContent = ${val};
          } else {
            el.value = ${val};
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          if (${pressEnter}) {
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
            el.form?.requestSubmit?.();
          }
          return { ok: true, tag: el.tagName, value_length: (${val}).length };
        })()`;
        const res = await cdp.send('Runtime.evaluate', { expression: js, returnByValue: true });
        return { text: JSON.stringify(res.result?.value ?? res, null, 2) };
      }

      case 'console_logs': {
        await cdp.send('Runtime.enable');
        await cdp.send('Log.enable');
        if (args.reload) {
          await cdp.send('Page.enable');
          await cdp.send('Page.reload', {});
        } else if (args.js) {
          await cdp.send('Runtime.evaluate', { expression: String(args.js), awaitPromise: true });
        }
        await sleep(Math.max(200, Math.min(15_000, Number(args.wait_ms ?? 1200))));
        const logs = [];
        for (const ev of cdp.events) {
          if (ev.method === 'Runtime.consoleAPICalled') {
            logs.push({
              source: 'console',
              type: ev.params.type,
              text: (ev.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' '),
            });
          } else if (ev.method === 'Runtime.exceptionThrown') {
            const d = ev.params.exceptionDetails || {};
            logs.push({
              source: 'exception',
              type: 'error',
              text: `${d.text || ''} ${d.exception?.description || ''}`.trim(),
              url: d.url,
              line: d.lineNumber,
            });
          } else if (ev.method === 'Log.entryAdded') {
            logs.push({
              source: ev.params.entry?.source || 'browser',
              type: ev.params.entry?.level,
              text: ev.params.entry?.text,
              url: ev.params.entry?.url,
            });
          }
        }
        return { text: JSON.stringify({ tab_id: tab.id, count: logs.length, logs }, null, 2) };
      }

      case 'network_logs': {
        await cdp.send('Network.enable');
        if (args.reload) {
          await cdp.send('Page.enable');
          await cdp.send('Page.reload', {});
        } else if (args.url) {
          await cdp.send('Page.enable');
          await cdp.send('Page.navigate', { url: String(args.url) });
        } else if (args.js) {
          await cdp.send('Runtime.evaluate', { expression: String(args.js), awaitPromise: true });
        }
        await sleep(Math.max(300, Math.min(20_000, Number(args.wait_ms ?? 1800))));
        const byId = new Map();
        for (const ev of cdp.events) {
          if (ev.method === 'Network.requestWillBeSent') {
            byId.set(ev.params.requestId, {
              id: ev.params.requestId,
              method: ev.params.request?.method,
              url: ev.params.request?.url,
              type: ev.params.type,
            });
          } else if (ev.method === 'Network.responseReceived') {
            const item = byId.get(ev.params.requestId) || { id: ev.params.requestId };
            item.status = ev.params.response?.status;
            item.mime = ev.params.response?.mimeType;
            byId.set(ev.params.requestId, item);
          } else if (ev.method === 'Network.loadingFailed') {
            const item = byId.get(ev.params.requestId) || { id: ev.params.requestId };
            item.failed = true;
            item.error = ev.params.errorText;
            byId.set(ev.params.requestId, item);
          }
        }
        const requests = Array.from(byId.values()).slice(0, 100);
        return { text: JSON.stringify({ tab_id: tab.id, count: requests.length, requests }, null, 2) };
      }

      case 'get_cookies': {
        const res = await cdp.send('Network.getCookies', args.url ? { urls: [String(args.url)] } : {});
        return { text: JSON.stringify({ tab_id: tab.id, count: res.cookies?.length ?? 0, cookies: res.cookies ?? [] }, null, 2) };
      }

      case 'set_cookie': {
        if (!args.name) throw new Error('op="set_cookie" cần truyền "name", "value" và "url" (hoặc "domain").');
        const res = await cdp.send('Network.setCookie', {
          name: String(args.name),
          value: String(args.value ?? ''),
          url: args.url ? String(args.url) : undefined,
          domain: args.domain ? String(args.domain) : undefined,
          path: args.cookie_path ? String(args.cookie_path) : '/',
        });
        return { text: JSON.stringify({ tab_id: tab.id, success: res.success }, null, 2) };
      }

      case 'cdp_click': {
        const x = Number(args.x ?? 0);
        const y = Number(args.y ?? 0);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
        return { text: JSON.stringify({ ok: true, tab_id: tab.id, op: 'cdp_click', x, y, stole_mouse: false }, null, 2) };
      }

      case 'cdp_type': {
        const txt = String(args.text ?? '');
        await cdp.send('Input.insertText', { text: txt });
        if (args.submit) {
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        }
        return { text: JSON.stringify({ ok: true, tab_id: tab.id, op: 'cdp_type', length: txt.length, stole_mouse: false }, null, 2) };
      }

      case 'screenshot': {
        await cdp.send('Page.enable');
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: Boolean(args.full_page),
        });
        const outPath = args.out_path
          ? expandHome(args.out_path)
          : path.join(os.tmpdir(), `upbrain-chrome-${Date.now()}.png`);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        const buf = Buffer.from(shot.data, 'base64');
        fs.writeFileSync(outPath, buf);
        const info = { ok: true, tab_id: tab.id, title: tab.title, url: tab.url, path: outPath, bytes: buf.length };
        if (args.return_image !== false) {
          return {
            text: JSON.stringify(info, null, 2),
            images: [{ mimeType: 'image/png', data: shot.data }],
          };
        }
        return { text: JSON.stringify(info, null, 2) };
      }

      default:
        throw new Error(
          `op không hợp lệ cho upbrain_chrome: ${op}. Hỗ trợ: launch, version, list_tabs, open_url, activate_tab, close_tab, navigate, eval_js, get_dom, click, type, console_logs, network_logs, get_cookies, set_cookie, screenshot.`,
        );
    }
  } finally {
    cdp.close();
  }
}

/* ==========================================================================
 * 5. ĐỊNH NGHĨA MCP TOOLS ĐỂ GẮN VÀO TOOLS CỦA UPBRAIN
 * ========================================================================== */

const DESKTOP_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string' } },
  },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
};

export const DESKTOP_TOOLS = [
  {
    name: 'upbrain_fs',
    description:
      'Đọc, tạo, ghi đè, nối thêm, sửa từng đoạn (find/replace), liệt kê thư mục, tìm kiếm chuỗi (grep), xóa, sao chép hoặc di chuyển tệp trực tiếp trên máy bên ngoài (hỗ trợ cả Windows, macOS, Linux). Dùng cho các AI Desktop bản thường sửa code/file ngoài máy.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: {
          type: 'string',
          enum: ['read', 'write', 'append', 'edit', 'tree', 'list', 'grep', 'stat', 'mkdir', 'delete', 'move', 'copy'],
          description: 'Thao tác tệp cần thực hiện (mặc định read).',
        },
        max_depth: { type: 'number', description: 'Độ sâu tối đa khi op="tree" (mặc định 3).' },
        path: { type: 'string', description: 'Đường dẫn tệp hoặc thư mục trên máy (hỗ trợ ~).' },
        dest: { type: 'string', description: 'Đường dẫn đích cho move hoặc copy.' },
        content: { type: 'string', description: 'Nội dung cần ghi cho write hoặc append.' },
        encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'Bảng mã khi đọc/ghi (mặc định utf8, dùng base64 cho file nhị phân).' },
        find: { type: 'string', description: 'Đoạn văn bản gốc cần tìm khi op="edit".' },
        replace: { type: 'string', description: 'Đoạn văn bản thay thế khi op="edit".' },
        replace_all: { type: 'boolean', description: 'Thay mọi vị trí khớp khi op="edit" (mặc định chỉ thay vị trí đầu tiên).' },
        edits: {
          type: 'array',
          description: 'Danh sách nhiều cặp { find, replace } để sửa nhiều chỗ cùng lúc khi op="edit".',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              find: { type: 'string' },
              replace: { type: 'string' },
            },
            required: ['find', 'replace'],
          },
        },
        start_line: { type: 'number', description: 'Dòng bắt đầu khi op="read" (mặc định 1).' },
        end_line: { type: 'number', description: 'Dòng kết thúc khi op="read".' },
        max_lines: { type: 'number', description: 'Số dòng tối đa đọc một lần (mặc định 400).' },
        query: { type: 'string', description: 'Chuỗi cần tìm khi op="grep".' },
        ignore_case: { type: 'boolean', description: 'Không phân biệt hoa thường khi grep (mặc định true).' },
        pattern: { type: 'string', description: 'Bộ lọc tên/đuôi tệp khi list hoặc grep (ví dụ ".js", "config").' },
        recursive: { type: 'boolean', description: 'Duyệt đệ quy thư mục con cho list hoặc delete.' },
        max_items: { type: 'number', description: 'Giới hạn số mục trả về khi list (mặc định 100).' },
        max_matches: { type: 'number', description: 'Giới hạn số dòng khớp khi grep (mặc định 50).' },
      },
      required: ['path'],
    },
    output: DESKTOP_OUTPUT,
    async execute(args) {
      return executeFs(args);
    },
  },
  {
    name: 'upbrain_shell',
    description:
      'CÔNG CỤ ƯU TIÊN SỐ 1 CHO MỌI TÁC VỤ HỆ THỐNG & DÒNG LỆNH (chạy ngầm 100% không hiện cửa sổ đen, không đè lên màn hình người dùng): chạy PowerShell/CMD/Bash/sh để build, test, git, cài gói, quản lý tiến trình/file/mạng, gọi API hoặc chạy script Python/Node thay vì chụp màn hình.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        command: { type: 'string', description: 'Câu lệnh cần chạy.' },
        cwd: { type: 'string', description: 'Thư mục làm việc (mặc định Active Workspace).' },
        shell: { type: 'string', enum: ['powershell', 'cmd', 'bash', 'sh'], description: 'Shell thực thi.' },
        timeout_sec: { type: 'number', description: 'Thời gian chờ tối đa tính bằng giây (mặc định 30, tối đa 300).' },
        background: { type: 'boolean', description: 'Chạy ngầm không chờ kết thúc (dùng cho dev server hoặc tác vụ nền).' },
        no_focus: { type: 'boolean', description: 'Giữ nguyên cửa sổ người dùng đang dùng, không cho tiến trình mới nhảy đè lên trước màn hình (tự thu nhỏ/trả lại focus trên Windows).' },
        gui: { type: 'boolean', description: 'Chỉ đặt true khi người dùng yêu cầu mở hẳn cửa sổ GUI lên màn hình.' },
        max_output_chars: { type: 'number', description: 'Giới hạn ký tự stdout/stderr trả về (mặc định 12000).' },
      },
      required: ['command'],
    },
    output: DESKTOP_OUTPUT,
    async execute(args) {
      return executeShell(args);
    },
  },
  {
    name: 'upbrain_screen',
    description:
      'CHỈ DÙNG KHI BẮT BUỘC PHẢI THAO TÁC GIAO DIỆN ĐỒ HOẠ (vẽ Paint, app không có CLI) HOẶC NGƯỜI DÙNG YÊU CẦU CHỤP MÀN HÌNH. KHÔNG dùng để kiểm tra lệnh shell/code. Ưu tiên bg_screenshot, bg_click, bg_type, minimize_window, close_window để KHÔNG làm cửa sổ đè lên màn hình người dùng.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: {
          type: 'string',
          enum: [
            'screen_info',
            'screenshot',
            'bg_screenshot',
            'move',
            'click',
            'dblclick',
            'rightclick',
            'drag',
            'scroll',
            'type',
            'key',
            'hotkey',
            'list_windows',
            'focus_window',
            'minimize_window',
            'close_window',
            'bg_click',
            'bg_type',
            'clipboard_get',
            'clipboard_set',
          ],
          description: 'Thao tác màn hình/cửa sổ (ưu tiên bg_* / minimize_window / close_window để không đè cửa sổ).',
        },
        x: { type: 'number', description: 'Toạ độ X trên màn hình (pixel).' },
        y: { type: 'number', description: 'Toạ độ Y trên màn hình (pixel).' },
        x2: { type: 'number', description: 'Toạ độ X đích khi kéo thả (drag).' },
        y2: { type: 'number', description: 'Toạ độ Y đích khi kéo thả (drag).' },
        delta: { type: 'number', description: 'Độ cuộn chuột (âm = cuộn xuống, dương = cuộn lên, vd -360).' },
        text: { type: 'string', description: 'Văn bản cần gõ (type/bg_type) hoặc ghi vào clipboard (clipboard_set).' },
        key: { type: 'string', description: 'Phím hoặc tổ hợp phím (vd "{ENTER}", "^c" trên Windows; "Return", "ctrl+c" trên Linux).' },
        title: { type: 'string', description: 'Tiêu đề cửa sổ cần focus hoặc gửi bg_click/bg_type.' },
        out_path: { type: 'string', description: 'Đường dẫn lưu file PNG khi chụp màn hình.' },
        return_image: { type: 'boolean', description: 'Đính kèm ảnh base64 trong kết quả MCP để AI nhìn trực tiếp (mặc định true).' },
      },
    },
    output: DESKTOP_OUTPUT,
    async execute(args) {
      return executeScreen(args);
    },
  },
  {
    name: 'upbrain_chrome',
    description:
      'Tự động hoá và gỡ lỗi trình duyệt qua Chrome DevTools Protocol (CDP) — MẶC ĐỊNH CHẠY HEADLESS ẨN (headless=true) để KHÔNG bật cửa sổ Chrome mới đè lên màn hình người dùng: đọc DOM, eval_js, cdp_click/cdp_type không chiếm chuột thật, bắt lỗi Console/Network, chụp trang web ngầm.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: {
          type: 'string',
          enum: [
            'launch',
            'version',
            'list_tabs',
            'open_url',
            'activate_tab',
            'close_tab',
            'navigate',
            'eval_js',
            'get_dom',
            'click',
            'type',
            'cdp_click',
            'cdp_type',
            'console_logs',
            'network_logs',
            'get_cookies',
            'set_cookie',
            'screenshot',
          ],
          description: 'Thao tác Chrome DevTools cần chạy (mặc định list_tabs).',
        },
        port: { type: 'number', description: 'Cổng remote debugging của Chrome (mặc định 9222).' },
        host: { type: 'string', description: 'Địa chỉ máy chạy Chrome CDP (mặc định 127.0.0.1).' },
        headless: { type: 'boolean', description: 'Chạy Chrome ẩn không mở cửa sổ đè màn hình khi op="launch" (mặc định TRUE; chỉ đặt false khi người dùng yêu cầu nhìn trực tiếp cửa sổ trình duyệt mới).' },
        force_new: { type: 'boolean', description: 'Ép mở tiến trình Chrome mới ngay cả khi cổng đã mở.' },
        chrome_path: { type: 'string', description: 'Đường dẫn file thực thi Chrome/Edge tuỳ chọn.' },
        user_data_dir: { type: 'string', description: 'Thư mục profile riêng khi launch Chrome.' },
        tab_id: { type: 'string', description: 'ID tab (hoặc một phần URL/tiêu đề) cần thao tác; bỏ trống sẽ lấy tab trang đầu tiên.' },
        url: { type: 'string', description: 'URL dùng cho launch, open_url, navigate, network_logs hoặc cookie.' },
        js: { type: 'string', description: 'Biểu thức JavaScript chạy trên trang (eval_js, console_logs, network_logs).' },
        await_promise: { type: 'boolean', description: 'Chờ Promise hoàn tất khi eval_js (mặc định true).' },
        selector: { type: 'string', description: 'CSS selector của phần tử cho get_dom, click, type.' },
        html: { type: 'boolean', description: 'Trả về outerHTML thay vì innerText khi get_dom.' },
        max_chars: { type: 'number', description: 'Giới hạn số ký tự DOM trả về (mặc định 15000).' },
        text: { type: 'string', description: 'Nội dung cần điền vào ô nhập khi op="type".' },
        submit: { type: 'boolean', description: 'Gửi phím Enter / submit form sau khi op="type".' },
        reload: { type: 'boolean', description: 'Tải lại trang trong khi thu thập console_logs hoặc network_logs.' },
        wait_ms: { type: 'number', description: 'Thời gian chờ thu thập log hoặc chờ tải trang (ms).' },
        name: { type: 'string', description: 'Tên cookie cho op="set_cookie".' },
        value: { type: 'string', description: 'Giá trị cookie cho op="set_cookie".' },
        domain: { type: 'string', description: 'Domain cookie cho op="set_cookie".' },
        cookie_path: { type: 'string', description: 'Path cookie cho op="set_cookie" (mặc định "/").' },
        x: { type: 'number', description: 'Toạ độ X trong viewport trang web khi dùng op="cdp_click" (click ảo không chiếm chuột thật).' },
        y: { type: 'number', description: 'Toạ độ Y trong viewport trang web khi dùng op="cdp_click".' },
        full_page: { type: 'boolean', description: 'Chụp toàn bộ chiều dài trang khi op="screenshot".' },
        out_path: { type: 'string', description: 'Đường dẫn lưu ảnh PNG khi chụp trang Chrome.' },
        return_image: { type: 'boolean', description: 'Đính kèm ảnh base64 trong kết quả MCP (mặc định true).' },
      },
    },
    output: DESKTOP_OUTPUT,
    async execute(args) {
      return executeChrome(args);
    },
  },
];

export default {
  executeFs,
  executeShell,
  executeScreen,
  executeChrome,
  DESKTOP_TOOLS,
};
