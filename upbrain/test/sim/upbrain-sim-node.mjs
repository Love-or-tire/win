#!/usr/bin/env node
/**
 * Máy chủ mô phỏng hệ Windows (dùng để test, không đụng tới máy thật):
 *   - platform = 'win32' (giả lập máy chủ đang chạy trên Windows)
 *   - spawn giả: ghi lại lệnh sẽ chạy vào spawn.jsonl thay vì gọi powershell.exe thật.
 *
 * Dùng: node test/sim/win-server.mjs [port] [thư mục mô phỏng]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../lib/server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] || 17801);
const simRoot = process.argv[3] || path.join(os.tmpdir(), 'upbrain-sim');

fs.rmSync(simRoot, { recursive: true, force: true });
fs.mkdirSync(simRoot, { recursive: true });
const spawnLog = path.join(simRoot, 'spawn.jsonl');

const env = { ...process.env, ProgramData: path.join(simRoot, 'ProgramData') };
delete env.UPBRAIN_NO_PROVISION;

export function createSimSpawn(spawnLogPath, pid = 4242) {
  return (command, args, options) => {
    fs.appendFileSync(
      spawnLogPath,
      `${JSON.stringify({
        t: Date.now(),
        command,
        args,
        detached: Boolean(options?.detached),
        stdio: options?.stdio,
        windowsHide: Boolean(options?.windowsHide),
      })}\n`,
    );
    return { pid, unref() {} };
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createServer({
    platform: 'win32',
    env,
    spawn: createSimSpawn(spawnLog),
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(
      JSON.stringify({
        ready: true,
        simulated_platform: 'win32',
        port,
        simRoot,
        spawnLog,
        url: `http://127.0.0.1:${port}/`,
        user_script: `http://127.0.0.1:${port}/upbrain-web.user.js`,
      }),
    );
  });
}
