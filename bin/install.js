#!/usr/bin/env node
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

if (process.platform !== 'win32') {
  console.error('Lỗi: Lệnh này chỉ dùng để cài đặt WinOps Agent trên Windows.');
  process.exit(1);
}

const scriptPath = path.resolve(__dirname, '..', 'scripts', 'install-win-agent.ps1');
const args = [
  '-NoProfile',
  '-ExecutionPolicy', 'Bypass',
  '-File', scriptPath,
  ...process.argv.slice(2),
];

const res = spawnSync('powershell.exe', args, { stdio: 'inherit' });
process.exit(res.status ?? 1);
