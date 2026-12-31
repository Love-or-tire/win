#!/usr/bin/env node
/**
 * Mô phỏng một ứng dụng AI (MCP client) vừa mở là tự kết nối:
 *   - tự spawn `upbrain mcp` (không hỏi người dùng);
 *   - gửi initialize → notifications/initialized → tools/list → tools/call;
 *   - kiểm tra server có hỏi gì không (stdout chỉ được là JSON-RPC, stderr rỗng);
 *   - đóng stdin → server tự thoát.
 *
 * Dùng: node test/sim/mcp-client-sim.mjs
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const BIN = path.join(ROOT, 'bin', 'upbrain.mjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass: Boolean(pass) });
  console.log(`${pass ? 'ĐẠT ' : 'HỎNG'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const child = spawn(process.execPath, [BIN, 'mcp'], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, UPBRAIN_NO_AUTO_BRIDGE: '1' },
});
let stdout = '';
let stderr = '';
child.stdout.setEncoding('utf8');
child.stderr.setEncoding('utf8');
child.stdout.on('data', (chunk) => (stdout += chunk));
child.stderr.on('data', (chunk) => (stderr += chunk));

const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);

send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'sim-client', version: '1.0' } } });
send({ jsonrpc: '2.0', method: 'notifications/initialized' });
send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'upbrain_env', arguments: {} } });
send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'upbrain_provision', arguments: { action: 'status' } } });

await sleep(900);

const lines = stdout.split('\n').filter((line) => line.trim());
let allJson = true;
for (const line of lines) {
  try {
    JSON.parse(line);
  } catch {
    allJson = false;
  }
}
check('Client tự kết nối: server trả lời ngay, không chờ người dùng', lines.length >= 4, `${lines.length} bản tin`);
check('Không hỏi gì: stdout chỉ có JSON-RPC', allJson, allJson ? '' : stdout.slice(0, 120));
check('Không hỏi gì: stderr rỗng', stderr.trim() === '', stderr.trim().slice(0, 120));

const parsed = lines.map((line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
});
const init = parsed.find((item) => item?.id === 1);
const list = parsed.find((item) => item?.id === 2);
const envCall = parsed.find((item) => item?.id === 3);
const provisionCall = parsed.find((item) => item?.id === 4);
check('initialize: serverInfo upbrain', init?.result?.serverInfo?.name === 'upbrain');
check('tools/list: 12 công cụ', list?.result?.tools?.length === 12, String(list?.result?.tools?.length));
check('tools/call upbrain_env chạy tự động', envCall?.result?.content?.[0]?.text?.includes('Nền tảng:'), envCall?.result?.content?.[0]?.text?.split('\n')[0]);
check('tools/call upbrain_provision status trả lời, không hỏi', provisionCall?.result?.content?.[0]?.text?.includes('Nền tảng:'), provisionCall?.result?.content?.[0]?.text?.split('\n')[0]);

// Đóng stdin: MCP client đóng kết nối thì server phải tự thoát.
child.stdin.end();
const exitCode = await new Promise((resolve) => {
  const timer = setTimeout(() => {
    child.kill('SIGKILL');
    resolve('timeout');
  }, 3000);
  child.once('exit', (code) => {
    clearTimeout(timer);
    resolve(code);
  });
});
check('Đóng kết nối: server tự thoát (không treo)', exitCode === 0 || exitCode === null, `exit=${exitCode}`);

const failed = results.filter((item) => !item.pass);
console.log(`\nTổng: ${results.length} kiểm tra, ${results.length - failed.length} đạt, ${failed.length} hỏng.`);
process.exit(failed.length ? 1 : 0);
