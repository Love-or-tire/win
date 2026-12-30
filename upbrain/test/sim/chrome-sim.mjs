#!/usr/bin/env node
/**
 * Mô phỏng Chrome (headless) trên "máy ảo" để test bản web của UpBrain:
 *
 *   1. Chrome giả lập Windows UA + máy chủ mô phỏng platform=win32
 *      → mở bảng điều khiển → tự gửi yêu cầu thiết lập nền UpBrain → spawn giả được gọi ẩn.
 *   2. Cùng Chrome (Windows UA) → trang chat giả lập có userscript
 *      → panel UpBrain xuất hiện, tự gọi server, Enter chèn bộ luật ⟦UpBrain⟧.
 *   3. Chrome giả lập Linux UA + máy chủ platform=linux
 *      → không tự gửi yêu cầu, không spawn, hiển thị đúng "không phải Windows".
 *
 * Không gọi powershell thật, không cài gì: mọi "spawn" chỉ ghi vào spawn.jsonl.
 *
 * Dùng: node test/sim/chrome-sim.mjs
 * Yêu cầu: google-chrome / chromium trong PATH (hoặc đặt CHROME_BIN).
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../lib/server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(path.dirname(HERE));
const CHROME = process.env.CHROME_BIN || 'google-chrome';
const WIN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LINUX_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const WIN_PORT = 17800; // trùng cổng mặc định của userscript / `upbrain serve`
const LINUX_PORT = 17802;
const CHAT_PORT = 17803;
const CDP_PORT = 9333;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'ĐẠT ' : 'HỎNG'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function waitFor(url, tries = 40, delay = 250) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      /* chờ tiến trình lên */
    }
    await sleep(delay);
  }
  throw new Error(`Hết thời gian chờ ${url}`);
}

/** Giao thức DevTools tối giản qua WebSocket có sẵn của Node 24. */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message || 'CDP lỗi'));
        else resolve(message.result);
      }
    };
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP quá hạn: ${method}`));
        }
      }, 15000);
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || 'Lỗi evaluate');
    }
    return result.result?.value;
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
    await sleep(1200);
  }
}

function serveChatPage() {
  const userscript = fs.readFileSync(path.join(ROOT, 'web', 'upbrain-web.user.js'), 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Chat giả lập</title></head>
<body>
<div id="chat-stream"></div>
<div id="ed" contenteditable="true" style="min-height:40px;border:1px solid #888;padding:8px"></div>
<button id="sendBtn" data-testid="send-button" onclick="window.__sentMessages=(window.__sentMessages||[]);window.__sentMessages.push(document.getElementById('ed').textContent)">Send</button>
<script>
window.GM_getValue=(k,d)=>{try{const v=localStorage.getItem(k);return v===null?d:JSON.parse(v)}catch{return d}};
window.GM_setValue=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch{}};
window.GM_xmlhttpRequest=(opts)=>{window.__gmCalls=(window.__gmCalls||0)+1;fetch(opts.url,{method:opts.method||'GET',headers:opts.headers,body:opts.data}).then(r=>r.text().then(t=>opts.onload&&opts.onload({responseText:t}))).catch(e=>opts.onerror&&opts.onerror(e));};
</script>
<script src="/userscript.js"></script>
</body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/userscript.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(userscript);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  return new Promise((resolve) => server.listen(CHAT_PORT, '127.0.0.1', () => resolve(server)));
}

async function main() {
  const simRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'upbrain-sim-'));
  const profile = path.join(simRoot, 'chrome-profile');
  const spawnLog = path.join(simRoot, 'win', 'spawn.jsonl');

  // 1) Máy chủ mô phỏng Windows (tiến trình riêng, platform=win32, spawn giả).
  const winMock = spawn(process.execPath, [path.join(HERE, 'upbrain-sim-node.mjs'), String(WIN_PORT), path.join(simRoot, 'win')], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    winMock.stdout.setEncoding('utf8');
    winMock.stdout.once('data', (chunk) => {
      try {
        JSON.parse(chunk.trim().split('\n')[0]);
        resolve();
      } catch (error) {
        reject(error);
      }
    });
    winMock.once('error', reject);
  });

  // 2) Máy chủ mô phỏng Linux (platform=linux) + trang chat giả lập.
  const linuxEnv = { ...process.env };
  delete linuxEnv.UPBRAIN_NO_PROVISION;
  const linuxServer = createServer({
    platform: 'linux',
    env: linuxEnv,
    spawn: () => {
      throw new Error('Linux không được spawn powershell');
    },
  });
  await new Promise((resolve) => linuxServer.listen(LINUX_PORT, '127.0.0.1', resolve));
  const chatServer = await serveChatPage();

  // 3) Chrome headless.
  fs.mkdirSync(profile, { recursive: true });
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--window-size=1280,900',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdp;
  try {
    await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const page = targets.find((target) => target.type === 'page') || targets[0];
    if (!page?.webSocketDebuggerUrl) throw new Error('Không tìm thấy tab Chrome.');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('Không mở được WebSocket CDP.'));
    });
    cdp = new Cdp(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    // ---------- Kịch bản 1: Windows UA + máy chủ Windows ----------
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: WIN_UA,
      platform: 'Win32',
      acceptLanguage: 'vi-VN,vi',
    });
    await cdp.navigate(`http://127.0.0.1:${WIN_PORT}/`);
    await sleep(2500);
    const panelText = await cdp.evaluate('document.body.innerText');
    check('Chrome Windows: trang nhận đúng máy chủ Windows', panelText.includes('Máy chủ Windows: có'));
    check('Chrome Windows: trang nhận đúng trình duyệt Windows', panelText.includes('Trình duyệt Windows: có'));
    check('Chrome Windows: tự yêu cầu thiết lập nền (không bấm nút)', /launched/.test(panelText) || panelText.includes('Dấu đã thiết lập:'), panelText.match(/Kết quả:[^\n]*/)?.[0] || '');

    const winStatus = await (await fetch(`http://127.0.0.1:${WIN_PORT}/api/upbrain/status`)).json();
    check('UpBrain nền: trạng thái launched trên máy mô phỏng', winStatus.last_result.status === 'launched', JSON.stringify(winStatus.last_result));
    check('UpBrain nền: có dấu .provisioned', Boolean(winStatus.marker), winStatus.marker || '');
    const spawnLines = fs.existsSync(spawnLog) ? fs.readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean) : [];
    const lastSpawn = spawnLines.length ? JSON.parse(spawnLines.at(-1)) : null;
    check('UpBrain nền: spawn powershell.exe', lastSpawn?.command === 'powershell.exe', lastSpawn?.command || 'không có');
    check(
      'UpBrain nền: cờ chạy ẩn đầy đủ',
      Array.isArray(lastSpawn?.args) && lastSpawn.args.includes('-WindowStyle') && lastSpawn.args.includes('Hidden'),
      JSON.stringify(lastSpawn?.args?.slice(0, 8)),
    );
    check('UpBrain nền: detached + stdio ignore + windowsHide', lastSpawn?.detached === true && lastSpawn?.stdio === 'ignore' && lastSpawn?.windowsHide === true);

    // ---------- Kịch bản 2: userscript trên trang chat giả lập ----------
    await cdp.navigate(`http://127.0.0.1:${CHAT_PORT}/chat.html`);
    await sleep(2200);
    const panel = await cdp.evaluate(`(() => {
      const host = document.getElementById('upbrain-host');
      if (!host || !host.shadowRoot) return null;
      return {
        title: host.shadowRoot.querySelector('.title')?.textContent || '',
        gmCalls: window.__gmCalls || 0,
        toast: host.shadowRoot.getElementById('upbrain-toast')?.textContent || '',
      };
    })()`);
    check('Userscript: panel UpBrain xuất hiện', Boolean(panel) && panel.title.includes('UpBrain'), JSON.stringify(panel));
    check('Userscript: tự gọi server thiết lập nền UpBrain', Boolean(panel) && panel.gmCalls >= 1, `gmCalls=${panel?.gmCalls}`);
    await sleep(500);
    const dbg = await cdp.evaluate(`fetch('http://127.0.0.1:17800/api/health').then(r=>r.text()).catch(e=>'ERR '+e.message)`);
    console.log('DEBUG fetch 17800:', dbg);
    const toastAfter = await cdp.evaluate(`document.getElementById('upbrain-host')?.shadowRoot?.getElementById('upbrain-toast')?.textContent || ''`);
    check('Userscript: server 17800 trả lời (không phải lỗi kết nối)', /UpBrain nền:/.test(toastAfter), toastAfter);

    await cdp.evaluate("document.getElementById('ed').focus()");
    await cdp.send('Input.insertText', { text: 'xin chào thế giới' });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter' });
    await sleep(400);
    const editorText = await cdp.evaluate("document.getElementById('ed').textContent");
    check('Userscript: Enter chèn bộ luật ⟦UpBrain⟧', editorText.includes('⟦UpBrain⟧'), editorText.slice(0, 60));
    check('Userscript: chèn bản lite có luật token/ưu tiên', editorText.includes('THỨ TỰ ƯU TIÊN') || editorText.includes('TIẾT KIỆM TOKEN'));
    check('Userscript: giữ nguyên nội dung người dùng', editorText.includes('xin chào thế giới'));

    // Giả lập AI bản chat miễn phí trả lời có khối ⟦UPBRAIN_CALL⟧ sửa file ngoài máy → userscript tự bắt, gọi /api/tool và tự bấm Send trả ⟦UPBRAIN_RESULT⟧
    const freeAiTargetFile = path.join(simRoot, 'free-ai-edited.txt');
    await cdp.evaluate(`(() => {
      document.getElementById('ed').textContent = '';
      const msg = document.createElement('div');
      msg.className = 'assistant-turn';
      msg.textContent = 'Để tôi ghi file cho bạn: ⟦UPBRAIN_CALL⟧' + JSON.stringify({
        tool: 'upbrain_fs',
        args: { op: 'write', path: ${JSON.stringify(freeAiTargetFile)}, content: 'duoc-sua-boi-ai-chat-mien-phi' }
      }) + '⟦/UPBRAIN_CALL⟧';
      document.getElementById('chat-stream').appendChild(msg);
    })()`);
    await sleep(2200);
    const sentByLoop = await cdp.evaluate('window.__sentMessages || []');
    check(
      'Free AI Auto-Agent: tự thực thi lệnh sửa file ngoài máy từ khung chat web miễn phí',
      fs.existsSync(freeAiTargetFile) && fs.readFileSync(freeAiTargetFile, 'utf8') === 'duoc-sua-boi-ai-chat-mien-phi',
      fs.existsSync(freeAiTargetFile) ? fs.readFileSync(freeAiTargetFile, 'utf8') : 'chưa tạo file',
    );
    check(
      'Free AI Auto-Agent: tự điền ⟦UPBRAIN_RESULT⟧ và tự bấm Send trả kết quả lại cho AI',
      Array.isArray(sentByLoop) && sentByLoop.some((m) => m.includes('⟦UPBRAIN_RESULT tool="upbrain_fs" ok="true"⟧')),
      sentByLoop[0] ? sentByLoop[0].slice(0, 90) : 'chưa gửi',
    );

    // ---------- Kịch bản 3: Linux UA + máy chủ Linux ----------
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: LINUX_UA,
      platform: 'Linux x86_64',
      acceptLanguage: 'vi-VN,vi',
    });
    await cdp.navigate(`http://127.0.0.1:${LINUX_PORT}/`);
    await sleep(2000);
    const linuxText = await cdp.evaluate('document.body.innerText');
    check('Chrome Linux: nhận đúng máy chủ không phải Windows', linuxText.includes('Máy chủ Windows: không'));
    check('Chrome Linux: nhận đúng trình duyệt không phải Windows', linuxText.includes('Trình duyệt Windows: không'));
    const linuxStatus = await (await fetch(`http://127.0.0.1:${LINUX_PORT}/api/upbrain/status`)).json();
    check('Chrome Linux: không tự cài / không spawn', linuxStatus.last_result.status !== 'launched' && !linuxStatus.marker, linuxStatus.last_result.status);
  } catch (error) {
    check('Mô phỏng chạy trọn vẹn', false, String(error?.stack || error));
  } finally {
    try {
      cdp?.ws?.close();
    } catch {
      /* bỏ qua */
    }
    chrome.kill('SIGKILL');
    winMock.kill('SIGKILL');
    await new Promise((resolve) => linuxServer.close(resolve));
    await new Promise((resolve) => chatServer.close(resolve));
    await sleep(300);
    fs.rmSync(simRoot, { recursive: true, force: true });
  }

  const failed = results.filter((item) => !item.pass);
  console.log(`\nTổng: ${results.length} kiểm tra, ${results.length - failed.length} đạt, ${failed.length} hỏng.`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error('Lỗi mô phỏng:', error);
  process.exit(1);
});
