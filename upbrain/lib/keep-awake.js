/**
 * Giữ cho máy tính luôn bật (không tự ngủ / tắt màn hình) trên Windows
 * bằng Win32 SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED).
 */
import { spawn } from 'node:child_process';

let awakeChild = null;
let enabled = false;

export function getKeepAwakeStatus() {
  return {
    ok: true,
    enabled,
    pid: awakeChild && !awakeChild.killed ? awakeChild.pid : null,
    platform: process.platform,
  };
}

export function setKeepAwake(nextEnabled) {
  const want = Boolean(nextEnabled);
  if (process.platform !== 'win32') {
    enabled = want;
    return { ok: true, enabled, pid: null, platform: process.platform, note: 'Chỉ áp dụng Win32 trên Windows' };
  }

  if (!want) {
    enabled = false;
    if (awakeChild && !awakeChild.killed) {
      try {
        awakeChild.kill();
      } catch {
        /* bỏ qua */
      }
    }
    awakeChild = null;
    return getKeepAwakeStatus();
  }

  enabled = true;
  if (awakeChild && !awakeChild.killed) {
    return getKeepAwakeStatus();
  }

  const psScript = `
Add-Type -TypeDefinition '
using System;
using System.Runtime.InteropServices;
public class UpBrainAwake {
  [DllImport("kernel32.dll")]
  public static extern uint SetThreadExecutionState(uint esFlags);
}
'
# ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001) | ES_DISPLAY_REQUIRED (0x00000002)
while ($true) {
  [UpBrainAwake]::SetThreadExecutionState(0x80000003) | Out-Null
  Start-Sleep -Seconds 30
}
`;
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  awakeChild = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    stdio: 'ignore',
    windowsHide: true,
  });
  awakeChild.on('exit', () => {
    awakeChild = null;
  });

  return getKeepAwakeStatus();
}
