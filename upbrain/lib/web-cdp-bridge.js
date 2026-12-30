import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const AI_WEB_HOSTS = [
  'gemini.google.com',
  'aistudio.google.com',
  'notebooklm.google.com',
  'antigravity.google',
  'chatgpt.com',
  'chat.openai.com',
  'claude.ai',
  'grok.com',
  'x.com/i/grok',
  'chat.deepseek.com',
  'perplexity.ai',
  'poe.com',
  'copilot.microsoft.com',
  'chat.qwen.ai',
  'qwen.ai',
  'chat.mistral.ai',
  'huggingface.co/chat',
  'kimi.com',
  'kimi.moonshot.cn',
  'meta.ai',
  'chat.z.ai',
  'chatglm.cn',
  'duck.ai',
  'you.com',
  'phind.com',
  'openrouter.ai/chat',
  'venice.ai',
];

function isAiWebUrl(rawUrl) {
  const s = String(rawUrl || '').toLowerCase();
  return AI_WEB_HOSTS.some((h) => s.includes(h));
}

function findChromeBinary() {
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    ];
    for (const p of candidates) {
      if (p && fs.existsSync(p)) return p;
    }
  }
  return 'google-chrome';
}

export function detectChromeTampermonkeyProfile() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return null;
  const userData = path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data');
  if (!fs.existsSync(userData)) return null;
  const TM_IDS = ['dhdgffkkebhmkfjojejmpbldmpobfkfo', 'jinjaccalgkegednnccohejagnlnfdag']; // Tampermonkey, Violentmonkey
  for (const entry of fs.readdirSync(userData, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const extDir = path.join(userData, entry.name, 'Extensions');
    if (!fs.existsSync(extDir)) continue;
    for (const id of TM_IDS) {
      if (fs.existsSync(path.join(extDir, id))) {
        return { userData, profileDir: entry.name, extensionId: id };
      }
    }
  }
  return null;
}

const CDP_SHIM = `
(() => {
  if (window.__upbrainCdpShim) return;
  window.__upbrainCdpShim = true;
  const waiters = new Map();
  let seq = 1;
  window.__upbrainResolve = (id, ok, payload) => {
    const cb = waiters.get(id);
    if (!cb) return;
    waiters.delete(id);
    cb(ok, payload);
  };
  window.GM_xmlhttpRequest = (opts) => {
    const id = seq++;
    const u = new URL(opts.url);
    waiters.set(id, (ok, payload) => {
      if (ok) opts.onload && opts.onload({ responseText: payload });
      else opts.onerror && opts.onerror(new Error(payload));
    });
    window.__upbrainBridge(JSON.stringify({
      id,
      method: opts.method || 'GET',
      path: u.pathname + u.search,
      body: opts.data,
    }));
  };
})();
`;

async function ensureBridgeServer(port, host) {
  try {
    const r = await fetch(`http://${host}:${port}/api/health`);
    if (r.ok) return null;
  } catch {
    /* server chưa chạy */
  }
  return startServer({ port, host });
}

async function attachTab(tabWsUrl, userscript, serverHost, serverPort) {
  const ws = new WebSocket(tabWsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let nextId = 1;
  const pending = new Map();
  const cdp = (method, params = {}) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  ws.onmessage = async (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__upbrainBridge') {
      const req = JSON.parse(msg.params.payload);
      try {
        const r = await fetch(`http://${serverHost}:${serverPort}${req.path}`, {
          method: req.method,
          headers: req.body ? { 'Content-Type': 'application/json' } : {},
          body: req.body || undefined,
        });
        const text = await r.text();
        await cdp('Runtime.evaluate', {
          expression: `window.__upbrainResolve && window.__upbrainResolve(${JSON.stringify(req.id)}, true, ${JSON.stringify(text)})`,
        });
      } catch (err) {
        await cdp('Runtime.evaluate', {
          expression: `window.__upbrainResolve && window.__upbrainResolve(${JSON.stringify(req.id)}, false, ${JSON.stringify(err.message)})`,
        });
      }
    }
  };

  await cdp('Runtime.enable');
  await cdp('Page.enable');
  await cdp('Runtime.addBinding', { name: '__upbrainBridge' });
  const bundle = `${CDP_SHIM}\n${userscript}`;
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: bundle });
  await cdp('Runtime.evaluate', { expression: bundle });

  return { ws, cdp };
}

export async function startWebCdpBridge(options = {}) {
  const url = options.url || 'https://gemini.google.com/app';
  const serverPort = Number(options.port || 17800);
  const serverHost = String(options.host || '127.0.0.1');
  const cdpPort = Number(options.cdpPort || 19450);
  const headless = options.headless === true;

  await ensureBridgeServer(serverPort, serverHost);

  const userscriptPath = path.join(ROOT, 'web', 'upbrain-web.user.js');
  const userscript = fs.readFileSync(userscriptPath, 'utf8');
  const chromeExe = findChromeBinary();
  const userDataDir = path.join(os.homedir(), '.upbrain', 'chrome-profile');
  fs.mkdirSync(userDataDir, { recursive: true });

  const chromeArgs = [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
  ];
  if (headless) chromeArgs.push('--headless=new', '--window-size=1280,800');
  chromeArgs.push(url);

  const child = spawn(chromeExe, chromeArgs, { stdio: 'ignore', detached: true });

  let tabWsUrl = null;
  for (let i = 0; i < 30; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      if (r.ok) {
        const tabs = await r.json();
        const page = tabs.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) {
          tabWsUrl = page.webSocketDebuggerUrl;
          break;
        }
      }
    } catch {
      /* chờ Chrome khởi động */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  if (!tabWsUrl) throw new Error('Không kết nối được Chrome CDP.');

  const { ws, cdp } = await attachTab(tabWsUrl, userscript, serverHost, serverPort);
  console.log(`[upbrain] Đã mở Chrome + gắn cầu nối UpBrain vào: ${url}`);
  console.log(`[upbrain] Cầu nối cục bộ: http://${serverHost}:${serverPort}/ (CDP port ${cdpPort})`);

  return { child, ws, cdp };
}

/**
 * Tự động theo dõi và gắn UpBrain vào MỌI tab AI Web (Gemini, ChatGPT, Claude, DeepSeek, Grok...)
 * trên Chrome mà không cần người dùng bấm bất kỳ nút nào.
 */
export async function startAutoWebWatcher(options = {}) {
  const serverPort = Number(options.port || 17800);
  const serverHost = String(options.host || '127.0.0.1');
  const cdpPorts = Array.isArray(options.cdpPorts) ? options.cdpPorts : [19450, 9222];
  const launchUrl = options.url || 'https://gemini.google.com/app';
  const headless = options.headless === true;

  await ensureBridgeServer(serverPort, serverHost);
  const userscript = fs.readFileSync(path.join(ROOT, 'web', 'upbrain-web.user.js'), 'utf8');

  const tmProfile = detectChromeTampermonkeyProfile();
  if (tmProfile && !headless && options.openRealChrome !== false) {
    const chromeExe = findChromeBinary();
    const realArgs = [
      `--profile-directory=${tmProfile.profileDir}`,
      `http://${serverHost}:${serverPort}/upbrain-web.user.js`,
      launchUrl,
    ];
    try {
      const realChild = spawn(chromeExe, realArgs, { stdio: 'ignore', detached: true });
      if (typeof realChild.unref === 'function') realChild.unref();
      console.log(`[upbrain-auto] Đã mở Chrome profile "${tmProfile.profileDir}" (có Tampermonkey) tới ${launchUrl}`);
    } catch {
      /* bỏ qua nếu không mở được */
    }
  }

  let anyAlive = false;
  for (const p of cdpPorts) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/json/version`);
      if (r.ok) {
        anyAlive = true;
        break;
      }
    } catch {
      /* chưa mở */
    }
  }

  let launchedChild = null;
  if (!anyAlive) {
    const chromeExe = findChromeBinary();
    const userDataDir = path.join(os.homedir(), '.upbrain', 'chrome-profile');
    fs.mkdirSync(userDataDir, { recursive: true });
    const chromeArgs = [
      `--remote-debugging-port=${cdpPorts[0]}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
    ];
    if (headless) chromeArgs.push('--headless=new', '--window-size=1280,800');
    chromeArgs.push(launchUrl);
    launchedChild = spawn(chromeExe, chromeArgs, { stdio: 'ignore', detached: true });
    if (typeof launchedChild.unref === 'function') launchedChild.unref();
  }

  const attachedTabs = new Map();

  const scan = async () => {
    for (const p of cdpPorts) {
      let tabs = [];
      try {
        const r = await fetch(`http://127.0.0.1:${p}/json/list`);
        if (!r.ok) continue;
        tabs = await r.json();
      } catch {
        continue;
      }
      for (const tab of tabs) {
        if (tab.type !== 'page' || !tab.webSocketDebuggerUrl) continue;
        if (!isAiWebUrl(tab.url)) continue;
        if (attachedTabs.has(tab.id)) continue;
        try {
          const conn = await attachTab(tab.webSocketDebuggerUrl, userscript, serverHost, serverPort);
          attachedTabs.set(tab.id, conn);
          conn.ws.onclose = () => attachedTabs.delete(tab.id);
          console.log(`[upbrain-auto] Đã tự gắn vào tab AI Web: ${tab.url}`);
        } catch {
          /* thử lại ở chu kỳ sau */
        }
      }
    }
  };

  for (let i = 0; i < 15; i += 1) {
    await scan();
    if (attachedTabs.size > 0) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  const timer = setInterval(() => {
    scan().catch(() => {});
  }, 2000);

  return {
    launchedChild,
    attachedTabs,
    stop: () => {
      clearInterval(timer);
      for (const conn of attachedTabs.values()) {
        try { conn.ws.close(); } catch {}
      }
      attachedTabs.clear();
    },
  };
}
