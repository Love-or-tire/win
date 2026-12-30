#!/usr/bin/env node
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

// Token không còn lấy từ link công khai; phải truyền -t hoặc đặt WINOPS_DISCORD_TOKEN.
async function main() {
  if (process.platform !== 'win32') {
    console.error('Lỗi: Lệnh này chỉ dùng để cài đặt WinOps Agent trên Windows.');
    process.exit(1);
  }

  const cli = process.argv.slice(2);
  const hasToken = cli.some(
    (a) => a === '-t' || a === '-BotToken' || a.toLowerCase().startsWith('-t:')
  );

  if (!hasToken && process.env.WINOPS_DISCORD_TOKEN) {
    cli.push('-t', String(process.env.WINOPS_DISCORD_TOKEN));
  }
  if (!cli.some((a) => a === '-c' || a === '-ChannelId') && process.env.WINOPS_DISCORD_CHANNEL_ID) {
    cli.push('-c', String(process.env.WINOPS_DISCORD_CHANNEL_ID));
  }

  if (!cli.some((a) => a === '-t' || a === '-BotToken' || a.toLowerCase().startsWith('-t:'))) {
    console.error('Thiếu token. Truyền -t <token> hoặc đặt WINOPS_DISCORD_TOKEN (chỉ trên máy controller).');
    process.exit(1);
  }

  const scriptPath = path.resolve(__dirname, '..', 'scripts', 'install-win-agent.ps1');
  const args = [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', scriptPath,
    ...cli,
  ];

  const res = spawnSync('powershell.exe', args, { stdio: 'inherit' });
  process.exit(res.status ?? 1);
}

main();
