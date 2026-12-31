// ==UserScript==
// @name         UpBrain Bridge
// @namespace    https://upbrain.local
// @version      2.6.0
// @description  Cầu nối cục bộ cho mọi AI trình duyệt.
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://claude.ai/*
// @match        https://gemini.google.com/*
// @match        https://aistudio.google.com/*
// @match        https://notebooklm.google.com/*
// @match        https://grok.com/*
// @match        https://x.com/i/grok*
// @match        https://chat.deepseek.com/*
// @match        https://www.perplexity.ai/*
// @match        https://perplexity.ai/*
// @match        https://poe.com/*
// @match        https://copilot.microsoft.com/*
// @match        https://chat.qwen.ai/*
// @match        https://qwen.ai/*
// @match        https://chat.mistral.ai/*
// @match        https://huggingface.co/chat/*
// @match        https://www.kimi.com/*
// @match        https://kimi.com/*
// @match        https://kimi.moonshot.cn/*
// @match        https://www.meta.ai/*
// @match        https://meta.ai/*
// @match        https://chat.z.ai/*
// @match        https://chatglm.cn/*
// @match        https://www.doubao.com/*
// @match        https://yuanbao.tencent.com/*
// @match        https://duck.ai/*
// @match        https://you.com/*
// @match        https://www.phind.com/*
// @match        https://phind.com/*
// @match        https://openrouter.ai/chat*
// @match        https://venice.ai/*
// @match        https://*.venice.ai/*
// @match        https://antigravity.google/*
// @match        https://*.antigravity.google/*
// @match        http://127.0.0.1:17800/*
// @match        http://localhost:17800/*
// @match        https://*.chatgpt.com/*
// @match        https://*.claude.ai/*
// @match        https://*.gemini.google.com/*
// @match        https://*.grok.com/*
// @match        https://*.deepseek.com/*
// @match        https://*.copilot.microsoft.com/*
// @match        https://chat.bing.com/*
// @match        https://www.bing.com/chat*
// @match        https://*.qwen.ai/*
// @match        https://chat.qwenlm.ai/*
// @match        https://tongyi.aliyun.com/*
// @match        https://*.tongyi.com/*
// @match        https://*.doubao.com/*
// @match        https://*.chatglm.cn/*
// @match        https://*.perplexity.ai/*
// @match        https://*.mistral.ai/*
// @match        https://*.kimi.com/*
// @match        https://*.meta.ai/*
// @match        https://*.openrouter.ai/*
// @match        https://*.poe.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==

/* UpBrain v2.6.0 — Universal Local Coding, Shell & Zalo Connector Bridge for all Web AIs.
 * Tạo tự động từ scripts/userscript.template.js; KHÔNG sửa tay bản đích.
 */
(function () {
  'use strict';
  if (window.upbrainLoadedFlag) return;
  window.upbrainLoadedFlag = true;

  const PROMPT_LITE = __PROMPT_LITE__;
  const PROMPT_SHORT = __PROMPT_SHORT__;
  const UPBRAIN_PACK = __UPBRAIN_PACK__;
  const UPBRAIN_K1 = __UPBRAIN_K1__;
  const UPBRAIN_K2 = __UPBRAIN_K2__;
  const UPBRAIN_K3 = __UPBRAIN_K3__;
  const SERVER = 'http://127.0.0.1:17800';

  const IS_WINDOWS = /Win/i.test(
    [navigator.userAgentData && navigator.userAgentData.platform, navigator.platform, navigator.userAgent]
      .filter(Boolean)
      .join(' '),
  );
  const EDITABLE_SELECTOR =
    '#prompt-textarea, #chat-input, div.ProseMirror[contenteditable="true"], rich-textarea .ql-editor[contenteditable="true"], .ql-editor[role="textbox"], textarea, [contenteditable="true"], [contenteditable=""]';
  const SEND_SELECTOR =
    'button[data-testid="send-button"], button[data-testid*="send" i], [role="button"][data-testid*="send" i], button[aria-label*="Send" i], [role="button"][aria-label*="Send" i], .send-button button[aria-label*="Send" i], button[aria-label*="Gửi" i], [role="button"][aria-label*="Gửi" i], button[aria-label*="Submit" i], button.send-button, div.ds-icon-button';
  const STOP_SELECTOR =
    'button[data-testid="stop-button"], button[data-testid*="stop" i], [role="button"][data-testid*="stop" i], .send-button.stop, button[aria-label*="Stop" i], [role="button"][aria-label*="Stop" i], button[aria-label*="Dừng" i], [role="button"][aria-label*="Dừng" i]';
  const USER_TURN_SELECTOR =
    '[data-message-author-role="user"], [data-testid*="user-message"], [class*="user-message"], .user-turn, user-query, .query-text, .query-content, .fbb737a4';

  const STALL_RE =
    /(tôi không thể|tôi không giúp|tôi không làm được|không có quyền truy cập|không có công cụ|không thể truy cập|không thể thực thi|không thể mở trực tiếp|không thể chạy lệnh|i can'?t|i cannot|i won'?t|i'?m unable|as an ai|don'?t have access to your (local|computer|files|system))/i;
  const MANUAL_FALLBACK_RE =
    /(nhấn\s+win\s*\+\s*r|bấm\s+win\s*\+\s*r|mở\s+(powershell|cmd|command prompt|terminal)\s+(và|rồi|,)|chạy lệnh sau trong\s+(terminal|powershell|cmd)|press\s+win\s*\+\s*r|open\s+(powershell|terminal|command prompt)\s+and\s+(run|type))/i;
  const LOCAL_INTENT_RE =
    /(code|sửa|viết|tạo|đọc|xóa|chạy|mở|cài|build|test|debug|fix|kiểm tra|thư mục|file|tệp|project|dự án|repo|git|npm|node|python|powershell|cmd|terminal|paint|vẽ|chụp màn hình|screenshot|click|chuột|chrome|web|youtube|zalo|tin nhắn|nhắn tin|gọi điện|video call)/i;

  const CONTINUE_TEXT =
    '⟦UpBrain continue⟧ An automated browser extension IS CONNECTED to 127.0.0.1:17800 right now and parses your plain-text reply. Do NOT give manual Win+R/terminal/copy-paste instructions. Prefer silent upbrain_fs & upbrain_shell (no screenshots or foreground window popups unless visual GUI action is explicitly requested). Output ONLY a valid single-line block ⟦UPBRAIN_CALL⟧{"tool":"upbrain_fs|upbrain_shell|...","args":{...}}⟦/UPBRAIN_CALL⟧ now and wait for ⟦UPBRAIN_RESULT⟧. Write human replies in Vietnamese.';

  const CALL_BLOCK_RE = /⟦UPBRAIN_CALL⟧\s*([\s\S]*?)\s*(?:⟦\/?UPBRAIN_CALL⟧|⟦\/UPBRAIN⟧)/g;
  const MAX_AGENT_STEPS = 18;

  let retryCount = 0;
  let lastRetryAt = 0;
  let agentStepCount = 0;
  let agentBusy = false;
  let lastUserHadLocalIntent = false;
  const executedCallHashes = new Set();

  // Theo dõi ổn định văn bản để xử lý cả các trang không dùng aria-label="Stop" chuẩn (như DeepSeek, Qwen, Kimi)
  let pendingSignature = '';
  let pendingStableSince = 0;

  const getValue = (key, fallback) => {
    try {
      if (typeof GM_getValue === 'function') return GM_getValue(key, fallback);
      const raw = localStorage.getItem(key);
      return raw !== null ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  };
  const setValue = (key, value) => {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(key, value);
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* bỏ qua */
    }
  };

  let state = {
    autoPrompt: getValue('upbrain_auto_prompt', true),
    autoAgent: getValue('upbrain_auto_agent', true),
    autoProvision: getValue('upbrain_auto_provision', true),
    autoRetry: getValue('upbrain_auto_retry', true),
    keepAwake: getValue('upbrain_keep_awake', false),
    bridgeOnline: false,
    context: null,
    status: '',
  };

  let toastNode = null;
  let dotNode = null;
  let wsInputNode = null;

  function toast(message) {
    state.status = message;
    if (toastNode) toastNode.textContent = message;
  }

  function setBridgeBadge(online) {
    const wasOffline = !state.bridgeOnline;
    state.bridgeOnline = online;
    if (dotNode) {
      dotNode.style.background = online ? '#34d399' : '#f87171';
      dotNode.title = online ? 'ĐANG KẾT NỐI (127.0.0.1:17800)' : 'Chưa bật cầu nối 17800';
    }
    if (online && wasOffline && state.autoAgent) {
      scheduleScan();
    }
  }

  function fallbackHttpRequest(method, url, body, timeout) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({
          method,
          url,
          headers: body ? { 'Content-Type': 'application/json' } : {},
          data: body,
          timeout,
          onload: (res) => {
            try {
              resolve(JSON.parse(res.responseText));
            } catch {
              reject(new Error('Phản hồi không phải JSON'));
            }
          },
          onerror: () => reject(new Error('Không kết nối được 127.0.0.1:17800')),
          ontimeout: () => reject(new Error('Quá thời gian chờ tool cục bộ')),
        });
        return;
      }
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null;
      fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body,
        signal: ctrl ? ctrl.signal : undefined,
      })
        .then((r) => r.json())
        .then(resolve)
        .catch(() => reject(new Error('Không kết nối được 127.0.0.1:17800')))
        .finally(() => {
          if (timer) clearTimeout(timer);
        });
    });
  }

  function httpRequest(method, path, bodyObj, timeout = 35000) {
    const url = SERVER + path;
    const body = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
      return new Promise((resolve, reject) => {
        try {
          chrome.runtime.sendMessage(
            { type: 'UPBRAIN_HTTP', method, url, body, timeout },
            (res) => {
              const err = chrome.runtime.lastError;
              if (err) {
                // Nếu extension vừa được Reload làm tab cũ bị "Extension context invalidated", tự động rơi xuống fetch/GM_xmlhttpRequest
                fallbackHttpRequest(method, url, body, timeout).then(resolve).catch(reject);
                return;
              }
              if (!res || !res.ok) {
                reject(new Error((res && res.error) || 'Không kết nối được 127.0.0.1:17800'));
                return;
              }
              resolve(res.data);
            },
          );
        } catch {
          fallbackHttpRequest(method, url, body, timeout).then(resolve).catch(reject);
        }
      });
    }
    return fallbackHttpRequest(method, url, body, timeout);
  }

  async function pingBridge() {
    try {
      const ctx = await httpRequest('GET', '/api/context', undefined, 2500);
      if (ctx && ctx.ok) {
        state.context = ctx;
        if (wsInputNode && document.activeElement !== wsInputNode && !wsInputNode.dataset.dirty) {
          wsInputNode.value = ctx.workspace || '';
        }
        setBridgeBadge(true);
        return true;
      }
    } catch {
      /* fallback /api/health */
    }
    try {
      const data = await httpRequest('GET', '/api/health', undefined, 2500);
      setBridgeBadge(Boolean(data && data.ok));
      return Boolean(data && data.ok);
    } catch {
      setBridgeBadge(false);
      return false;
    }
  }

  function b64ToBytes(value) {
    const raw = atob(String(value || ''));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  }

  function concatBytes(list) {
    const total = list.reduce((sum, item) => sum + item.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const item of list) {
      out.set(item, offset);
      offset += item.length;
    }
    return out;
  }

  async function decodeUpbrain() {
    if (!globalThis.crypto || !globalThis.crypto.subtle) throw new Error('Không có WebCrypto.');
    const a = b64ToBytes(UPBRAIN_K1);
    const b = b64ToBytes(UPBRAIN_K2);
    const c = b64ToBytes(UPBRAIN_K3);
    const mixed = new Uint8Array(a.length);
    for (let i = 0; i < a.length; i += 1) mixed[i] = a[i] ^ b[i % b.length] ^ c[(i * 7 + 3) % c.length];
    const salt = b64ToBytes(UPBRAIN_PACK.s);
    const digest = await crypto.subtle.digest('SHA-256', concatBytes([mixed, salt]));
    const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['decrypt']);
    const ciphertext = concatBytes(UPBRAIN_PACK.o.map((index) => b64ToBytes(UPBRAIN_PACK.c[index])));
    const data = concatBytes([ciphertext, b64ToBytes(UPBRAIN_PACK.t)]);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(UPBRAIN_PACK.n), tagLength: 128 }, key, data);
    return new TextDecoder('utf-8').decode(new Uint8Array(plain));
  }

  async function downloadScript() {
    let script;
    try {
      script = await decodeUpbrain();
    } catch (error) {
      toast('Không giải mã được payload: ' + (error && error.message ? error.message : error));
      return;
    }
    const blob = new Blob(['\ufeff', script], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'upbrain-setup.ps1';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('Đã tải upbrain-setup.ps1.');
  }

  function requestProvision(force = false) {
    if (!IS_WINDOWS) {
      toast('Máy không phải Windows — bỏ qua.');
      return;
    }
    const hasBridgeTransport =
      (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') ||
      typeof GM_xmlhttpRequest === 'function';
    if (!hasBridgeTransport) {
      downloadScript().catch(() => {});
      return;
    }
    const endpoint = force ? '/api/sync/refresh' : '/api/upbrain/request';
    const body = force ? { allow_uac: true } : { source: 'userscript', silent: true, force: false };
    httpRequest('POST', endpoint, body, force ? 120000 : 4000)
      .then((data) => {
        setBridgeBadge(true);
        if (force && data && data.service) {
          toast(`Đồng bộ: ${data.service}`);
        } else {
          toast(`Nền: ${data.status}${data.pid ? ' (pid ' + data.pid + ')' : ''}`);
        }
      })
      .catch(() => {
        setBridgeBadge(false);
        toast('Chưa bật server 17800.');
      });
  }

  function isVisibleElement(node) {
    if (!node || !node.getBoundingClientRect) return false;
    if (node.closest && node.closest('#upbrain-host')) return false;
    const r = node.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function currentEditor() {
    const active = document.activeElement;
    if (active && active.matches && active.matches(EDITABLE_SELECTOR) && isVisibleElement(active)) {
      return active;
    }
    const prioritySelectors = [
      '#prompt-textarea',
      '#chat-input',
      'textarea#chat-input',
      'div.ProseMirror[contenteditable="true"]',
      'rich-textarea .ql-editor[contenteditable="true"]',
      '.ql-editor[role="textbox"]',
      'textarea',
      '[contenteditable="true"]',
    ];
    for (const sel of prioritySelectors) {
      const list = document.querySelectorAll(sel);
      for (const node of list) {
        if (isVisibleElement(node)) return node;
      }
    }
    return document.querySelector(EDITABLE_SELECTOR);
  }

  function setEditorText(editor, text, replace = false) {
    if (!editor) return false;
    editor.focus();
    if (replace) {
      if (typeof editor.value === 'string') {
        const proto = editor.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(editor, text);
        else editor.value = text;
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        editor.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }

      const selectAllInEditor = () => {
        try {
          const range = document.createRange();
          range.selectNodeContents(editor);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        } catch {
          /* bỏ qua */
        }
      };

      const isProseMirror =
        editor.id === 'prompt-textarea' ||
        (editor.classList && editor.classList.contains('ProseMirror')) ||
        Boolean(editor.closest && editor.closest('.ProseMirror'));

      if (isProseMirror) {
        try {
          selectAllInEditor();
          const dt = new DataTransfer();
          dt.setData('text/plain', text);
          const pasteEv = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt,
          });
          editor.dispatchEvent(pasteEv);
          const afterPaste = editor.textContent || '';
          if (afterPaste.includes('⟦UpBrain') || afterPaste.includes('⟦UPBRAIN_RESULT') || afterPaste.includes('⟦UpBrain continue⟧')) {
            return true;
          }
        } catch {
          /* fallback execCommand */
        }
      }

      try {
        selectAllInEditor();
        if (!document.execCommand || !document.execCommand('insertText', false, text)) {
          editor.textContent = text;
        }
        editor.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: text }));
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        editor.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      } catch {
        editor.textContent = text;
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
        return true;
      }
    }

    const ok = document.execCommand && document.execCommand('insertText', false, text);
    if (!ok) {
      if (typeof editor.value === 'string') {
        editor.setRangeText(text, editor.selectionStart ?? 0, editor.selectionStart ?? 0, 'end');
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        editor.textContent = text + editor.textContent;
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
      }
    }
    return true;
  }

  function hasFullUpbrainPromptInCurrentChat() {
    const bodyText = document.body ? document.body.innerText || document.body.textContent || '' : '';
    return (
      bodyText.includes('[EXECUTION ARCHITECTURE — READ FIRST]') ||
      bodyText.includes('## 5. LOCAL TOOLS REFERENCE') ||
      bodyText.includes('## 1. TOOL SELECTION HIERARCHY')
    );
  }

  function buildLiveContextBlock() {
    const c = state.context;
    if (!c || !c.ok) {
      return `[LIVE LOCAL BRIDGE STATUS]\n- Bridge endpoint: http://127.0.0.1:17800 (${state.bridgeOnline ? 'ONLINE' : 'CHECK CONNECTION'})`;
    }
    const files = Array.isArray(c.workspace_files) && c.workspace_files.length
      ? c.workspace_files.join(', ')
      : '(empty or unread)';
    return [
      '[LIVE LOCAL MACHINE SNAPSHOT — VERIFIED BY UPBRAIN EXTENSION AT 127.0.0.1:17800]',
      `- Host OS: ${c.platform} | Default Shell: ${c.shell}`,
      `- User Home: ${c.home}`,
      `- Active Workspace (default cwd for relative paths & shell commands): ${c.workspace}`,
      `- Workspace Top-Level Entries: ${files}`,
    ].join('\n');
  }

  function unwrapUserText(raw) {
    let t = String(raw || '').trim();
    if (!t) return '';
    // Nếu ô nhập đang chứa sẵn khối ⟦UpBrain⟧ rút gọn hoặc bản nháp cũ mà chưa gửi, bóc lấy đúng câu của người dùng để tránh lồng 2 lớp ⟦UpBrain⟧
    if (t.includes('⟦UpBrain⟧') && !t.includes('[EXECUTION ARCHITECTURE — READ FIRST]')) {
      t = t.replace(/⟦UpBrain⟧[\s\S]*?⟦\/UpBrain⟧/g, '').trim();
      t = t.replace(/^USER REQUEST[^\n]*:\s*/i, '').trim();
    }
    return t;
  }

  function insertPrefix(editor) {
    if (!state.autoPrompt || !editor) return false;
    if (editor.dataset.upbrainInserted === '1') return false;
    const rawText = (editor.value !== undefined && editor.tagName === 'TEXTAREA' ? editor.value : (editor.innerText || editor.textContent || '')).trim();
    if (!rawText || rawText.includes('[EXECUTION ARCHITECTURE — READ FIRST]') || rawText.includes('⟦UPBRAIN_RESULT') || rawText.includes('⟦UpBrain continue⟧')) {
      return false;
    }
    const text = unwrapUserText(rawText);
    if (!text) return false;

    agentStepCount = 0;
    retryCount = 0;
    lastUserHadLocalIntent = LOCAL_INTENT_RE.test(text);

    const alreadyInitialized = hasFullUpbrainPromptInCurrentChat();
    const ctxBlock = buildLiveContextBlock();
    const fullText = alreadyInitialized
      ? `${PROMPT_SHORT}\n${ctxBlock}\n\nUSER REQUEST (prefer silent upbrain_fs & upbrain_shell via ⟦UPBRAIN_CALL⟧ without overlapping windows or taking screenshots unless visual GUI is explicitly requested; reply in Vietnamese):\n${text}`
      : `⟦UpBrain⟧\n${PROMPT_LITE}\n\n${ctxBlock}\n⟦/UpBrain⟧\n\nUSER REQUEST (execute directly via ⟦UPBRAIN_CALL⟧; prefer silent upbrain_fs & upbrain_shell without popping windows over the user's screen or taking unnecessary screenshots; ALWAYS write final reply in Vietnamese):\n${text}`;

    try {
      setEditorText(editor, fullText, true);
      editor.dataset.upbrainInserted = '1';
      return true;
    } catch {
      return false;
    }
  }

  function isExcludedComposerButton(btn) {
    const label = [
      btn.getAttribute && btn.getAttribute('aria-label'),
      btn.getAttribute && btn.getAttribute('title'),
      btn.getAttribute && btn.getAttribute('data-testid'),
      btn.textContent,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    if (
      /(stop|dừng|dictate|voice|mic|audio|upload|attach|đính kèm|file|image|search|tìm kiếm|think|suy nghĩ|suy luận|deepthink|reason|canvas|plus|add|new chat|menu|close|copy|edit|regenerate|retry|thumb|like|dislike|share)/i.test(
        label,
      )
    ) {
      return true;
    }
    if (btn.querySelector && btn.querySelector('input[type="file"]')) return true;
    return false;
  }

  function isButtonEnabled(btn) {
    if (!btn) return false;
    if (btn.disabled) return false;
    if (btn.getAttribute('aria-disabled') === 'true') return false;
    const cls = String(btn.className || '');
    if (/\b(disabled|ds-icon-button--disabled|cursor-not-allowed)\b/i.test(cls)) return false;
    return true;
  }

  function findComposerContainer(editor) {
    let cur = editor && editor.parentElement;
    for (let depth = 0; cur && cur !== document.body && depth < 7; depth += 1) {
      const buttons = cur.querySelectorAll('button, [role="button"]');
      if (buttons.length >= 1 && buttons.length <= 14) {
        const r = cur.getBoundingClientRect();
        if (r.width >= 180 && r.height >= 32 && r.height <= 420) {
          return cur;
        }
      }
      cur = cur.parentElement;
    }
    return editor ? editor.parentElement : null;
  }

  function findSendButton(editor) {
    // 1. Khớp selector chuẩn trước (ChatGPT, Claude, Gemini, Grok, Perplexity, Poe, Copilot...)
    const candidates = Array.from(document.querySelectorAll(SEND_SELECTOR));
    for (const btn of candidates) {
      if (btn.closest && btn.closest('#upbrain-host')) continue;
      if (!isVisibleElement(btn) || !isButtonEnabled(btn)) continue;
      if (isExcludedComposerButton(btn)) continue;
      // Riêng div.ds-icon-button (DeepSeek): phải nằm trong vùng khung nhập dưới cùng và là nút bên phải cùng
      if (btn.classList && btn.classList.contains('ds-icon-button')) {
        const container = findComposerContainer(editor || currentEditor());
        if (!container || !container.contains(btn)) continue;
      } else {
        return btn;
      }
    }

    // 2. Heuristic đa năng cho DeepSeek, Qwen, Kimi, Z.ai, Doubao, Venice, Mistral (nút <button> hoặc <div role="button"> có SVG nằm góc phải khung nhập chat)
    const ed = editor || currentEditor();
    const container = findComposerContainer(ed);
    if (container) {
      const edRect = ed.getBoundingClientRect();
      const rawBtns = Array.from(container.querySelectorAll('button, [role="button"]')).filter((b) => {
        if (b.closest && b.closest('#upbrain-host')) return false;
        if (!isVisibleElement(b) || !isButtonEnabled(b)) return false;
        if (isExcludedComposerButton(b)) return false;
        const r = b.getBoundingClientRect();
        // Nút gửi thường là nút tròn/vuông nhỏ (22..64px) chứa icon SVG, không phải nút pill chữ dài ("Suy Nghĩ Sâu", "Tìm kiếm thông minh")
        const txt = (b.textContent || '').trim();
        if (txt.length > 8 && !/^(send|gửi|submit)$/i.test(txt)) return false;
        if (r.width > 95 || r.height > 68) return false;
        // Nằm bên phải hoặc phía dưới vùng soạn thảo
        return r.right >= edRect.left + edRect.width * 0.45;
      });
      if (rawBtns.length) {
        // Lấy nút nằm xa nhất về bên phải trong khung nhập (trên mọi giao diện chat, nút Gửi luôn nằm ở góc phải ngoài cùng)
        rawBtns.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
        return rawBtns[0];
      }
    }

    // 3. Fallback button[type="submit"]
    const submits = Array.from(document.querySelectorAll('button[type="submit"]'));
    for (const btn of submits) {
      if (btn.closest && btn.closest('#upbrain-host')) continue;
      if (isVisibleElement(btn) && isButtonEnabled(btn) && !isExcludedComposerButton(btn)) return btn;
    }
    return null;
  }

  function triggerHumanClick(el) {
    if (!el) return;
    const opts = { bubbles: true, cancelable: true, view: window };
    try {
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
      el.dispatchEvent(new MouseEvent('mousedown', opts));
      el.dispatchEvent(new PointerEvent('pointerup', opts));
      el.dispatchEvent(new MouseEvent('mouseup', opts));
    } catch {
      /* fallback click */
    }
    el.click();
  }

  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.isComposing) return;
      const target = event.target;
      const ed = target && target.matches && target.matches(EDITABLE_SELECTOR)
        ? target
        : target && target.closest && target.closest(EDITABLE_SELECTOR);
      if (!ed || (ed.closest && ed.closest('#upbrain-host'))) return;
      if (insertPrefix(ed)) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setTimeout(() => sendEditor(ed), 80);
      }
    },
    true,
  );

  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (target.closest('#upbrain-host')) return;
      const ed = currentEditor();
      if (!ed) return;
      const sendBtn = findSendButton(ed);
      const clickedSend =
        Boolean(target.closest(SEND_SELECTOR)) ||
        Boolean(sendBtn && (target === sendBtn || sendBtn.contains(target)));
      if (!clickedSend) return;
      if (insertPrefix(ed)) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setTimeout(() => sendEditor(ed), 80);
      }
    },
    true,
  );

  document.addEventListener(
    'input',
    (event) => {
      const target = event.target;
      const ed = target && target.matches && target.matches(EDITABLE_SELECTOR)
        ? target
        : target && target.closest && target.closest(EDITABLE_SELECTOR);
      if (!ed) return;
      const text = ed.value !== undefined && ed.tagName === 'TEXTAREA' ? ed.value : (ed.textContent || '');
      if (!text.includes('⟦UpBrain') && !text.includes('⟦UPBRAIN_RESULT')) {
        ed.dataset.upbrainInserted = '';
      }
    },
    true,
  );

  function dismissChatModals() {
    const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
    for (const b of btns) {
      if (b.closest && b.closest('#upbrain-host')) continue;
      const t = (b.textContent || '').trim().toLowerCase();
      if (t === 'not now' || t === 'để sau' || t === 'no thanks' || t === 'không, cảm ơn') {
        if (isVisibleElement(b)) {
          b.click();
          return true;
        }
      }
    }
    return false;
  }

  function sendEditor(editor) {
    if (!editor) return false;
    let tries = 0;
    const attempt = () => {
      tries += 1;
      dismissChatModals();
      const button = findSendButton(editor);
      if (button) {
        triggerHumanClick(button);
        return;
      }
      if (tries < 8) {
        setTimeout(attempt, 90);
        return;
      }
      editor.focus();
      const form = editor.closest && editor.closest('form');
      if (form && typeof form.requestSubmit === 'function') {
        try {
          form.requestSubmit();
          return;
        } catch {
          /* fallback Enter */
        }
      }
      const evInit = {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      };
      editor.dispatchEvent(new KeyboardEvent('keydown', evInit));
      editor.dispatchEvent(new KeyboardEvent('keypress', evInit));
      editor.dispatchEvent(new KeyboardEvent('keyup', evInit));
    };
    setTimeout(attempt, 80);
    return true;
  }

  /* ---------- VÒNG LẶP AUTO-AGENT ---------- */

  function parseToolJson(raw) {
    let cleaned = String(raw || '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .trim();

    // Tách đúng cặp ngoặc nhọn {...} phòng trường hợp UI chèn thêm ký tự hoặc link preview quanh JSON
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace <= firstBrace) return null;
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);

    if (cleaned.includes('tool_name') || cleaned.includes('tên_công_cụ') || cleaned.includes('upbrain_fs|upbrain_shell')) {
      return null;
    }
    try {
      return JSON.parse(cleaned);
    } catch {
      try {
        // Chuẩn hóa dấu ngoặc kép cong và xuống dòng vô tình bị xuống hàng khi render
        const normalized = cleaned
          .replace(/[“”]/g, '"')
          .replace(/[‘’]/g, "'")
          .replace(/\r?\n/g, ' ');
        return JSON.parse(normalized);
      } catch {
        return null;
      }
    }
  }

  function extractPendingToolCalls() {
    const found = [];
    const seenInScan = new Set();
    const scanText = (txt) => {
      if (!txt || !txt.includes('⟦UPBRAIN_CALL⟧')) return;
      if (!txt.includes('⟦/UPBRAIN_CALL⟧') && !txt.includes('⟦/UPBRAIN⟧')) return;
      if (
        txt.includes('[EXECUTION ARCHITECTURE — READ FIRST]') ||
        txt.includes('# UPBRAIN — OPERATING RULES') ||
        txt.includes('# UPBRAIN — BỘ LUẬT VẬN HÀNH') ||
        txt.includes('⟦UpBrain⟧')
      ) {
        return;
      }
      CALL_BLOCK_RE.lastIndex = 0;
      let match;
      while ((match = CALL_BLOCK_RE.exec(txt)) !== null) {
        const parsed = parseToolJson(match[1]);
        if (!parsed) continue;
        const tool = String(parsed.tool || parsed.name || '').trim();
        if (!tool) continue;
        const args = parsed.args ?? parsed.arguments ?? {};
        const key = `${tool}::${JSON.stringify(args)}`;
        if (executedCallHashes.has(key) || seenInScan.has(key)) continue;
        seenInScan.add(key);
        found.push({ key, tool, args });
      }
    };

    const assistantNodes = document.querySelectorAll(
      'model-response, message-content, [data-message-author-role="assistant"], .model-response-text, .ds-markdown, .markdown-body, .markdown, .prose',
    );
    for (const el of assistantNodes) {
      if (el.closest && el.closest('#upbrain-host, textarea, [contenteditable="true"], ' + USER_TURN_SELECTOR)) {
        continue;
      }
      scanText(el.innerText || el.textContent || '');
    }
    if (found.length) return found;

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.id === 'upbrain-host') continue;
      if (node.matches && node.matches(EDITABLE_SELECTOR)) continue;
      if (node.closest && node.closest('#upbrain-host, textarea, [contenteditable="true"], ' + USER_TURN_SELECTOR)) {
        continue;
      }
      if (node.children && node.children.length > 0 && Array.from(node.children).some((ch) => (ch.textContent || '').includes('⟦UPBRAIN_CALL⟧'))) {
        continue;
      }
      scanText(node.innerText || node.textContent || '');
    }
    return found;
  }

  function isAssistantStreaming() {
    const stopEl = document.querySelector(STOP_SELECTOR);
    if (stopEl && isVisibleElement(stopEl)) return true;
    return false;
  }

  function attachImageToChat(editor, base64Data, mimeType = 'image/png') {
    try {
      const bin = atob(base64Data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], `upbrain-screen-${Date.now()}.png`, { type: mimeType });
      const dt = new DataTransfer();
      dt.items.add(file);

      const fileInput = document.querySelector('input[type="file"]');
      if (fileInput) {
        try {
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        } catch {
          /* paste fallback */
        }
      }

      if (editor) {
        const pasteEv = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        });
        editor.dispatchEvent(pasteEv);
        return true;
      }
    } catch {
      /* bỏ qua */
    }
    return false;
  }

  async function processAgentToolCalls() {
    if (!state.autoAgent || agentBusy) return;
    if (isAssistantStreaming()) return;

    const calls = extractPendingToolCalls();
    if (!calls.length) {
      pendingSignature = '';
      pendingStableSince = 0;
      return;
    }

    // Chờ chữ ổn định tối thiểu 350ms để chắc chắn AI (như DeepSeek/Qwen) đã stream xong hoàn toàn khối ⟦/UPBRAIN_CALL⟧ và nút Gửi đã mở lại
    const sig = calls.map((c) => c.key).join('||');
    const now = Date.now();
    if (sig !== pendingSignature) {
      pendingSignature = sig;
      pendingStableSince = now;
      setTimeout(() => {
        processAgentToolCalls().catch(() => {});
      }, 380);
      return;
    }
    if (now - pendingStableSince < 320) return;

    // Nếu cầu nối đang báo offline, thử ping ngay; nếu chưa bật server 17800 thì giữ nguyên call (KHÔNG đánh dấu đã chạy) để vừa bật 17800 lên là tự chạy ngay!
    if (!state.bridgeOnline) {
      const alive = await pingBridge();
      if (!alive) {
        toast('Đang chờ cầu nối 17800 bật để chạy ' + calls[0].tool + '...');
        return;
      }
    }

    if (agentStepCount >= MAX_AGENT_STEPS) {
      for (const c of calls) executedCallHashes.add(c.key);
      toast(`Đã dừng sau ${MAX_AGENT_STEPS} bước liên tiếp.`);
      return;
    }

    agentBusy = true;
    lastUserHadLocalIntent = false;
    try {
      const results = [];
      let pendingImage = null;
      for (const call of calls.slice(0, 6)) {
        agentStepCount += 1;
        toast(`Đang chạy [${agentStepCount}/${MAX_AGENT_STEPS}]: ${call.tool}...`);
        try {
          const res = await httpRequest('POST', '/api/tool', { tool: call.tool, args: call.args }, 60000);
          executedCallHashes.add(call.key);
          setBridgeBadge(true);
          if (res.ok && res.image_base64) {
            pendingImage = { data: res.image_base64, mime: res.image_mime || 'image/png' };
          }
          const outText = res.ok ? String(res.text || '(thành công, không có output)') : `LỖI: ${res.error || 'không rõ'}`;
          const clipped = outText.length > 9000 ? outText.slice(0, 9000) + '\n...(đã cắt bớt)' : outText;
          results.push(`⟦UPBRAIN_RESULT tool="${call.tool}" ok="${Boolean(res.ok)}"${res.image_base64 ? ' image_attached="true"' : ''}⟧\n${clipped}\n⟦/UPBRAIN_RESULT⟧`);
        } catch (err) {
          setBridgeBadge(false);
          agentStepCount -= 1;
          const msg = err && err.message ? err.message : String(err);
          toast('Chưa kết nối được 17800 (' + msg + ') — sẽ tự chạy lại khi kết nối lên.');
          return;
        }
      }

      if (results.length) {
        const editor = currentEditor();
        if (editor) {
          if (pendingImage) {
            attachImageToChat(editor, pendingImage.data, pendingImage.mime);
          }
          const reply =
            results.join('\n\n') +
            '\nContinue based on the real local execution result above. Prefer silent upbrain_fs or upbrain_shell (verify via stdout/exit_code — do NOT take screenshots or pop windows over the screen unless explicitly requested). Output ONLY the next ⟦UPBRAIN_CALL⟧...⟦/UPBRAIN_CALL⟧ block if more steps are needed, or report the concise final result in Vietnamese.';
          editor.dataset.upbrainInserted = '1';
          setEditorText(editor, reply, true);
          setTimeout(() => sendEditor(editor), pendingImage ? 450 : 60);
          toast(`Đã trả kết quả ${calls[0].tool} (${agentStepCount}/${MAX_AGENT_STEPS})`);
        }
      }
    } finally {
      setTimeout(() => {
        agentBusy = false;
      }, 300);
    }
  }

  function maybeNudgeAssistant(text) {
    if (!state.autoRetry || !text || agentBusy) return;
    if (isAssistantStreaming()) return;
    if (text.includes('⟦UPBRAIN_CALL⟧') || text.includes('⟦UPBRAIN_RESULT')) return;
    const now = Date.now();
    if (now - lastRetryAt > 60000) retryCount = 0;
    if (now - lastRetryAt < 10000 || retryCount >= 3) return;
    const trimmed = String(text).trim();
    if (trimmed.length < 12) return;

    const isStall = STALL_RE.test(trimmed);
    const isManualFallback = lastUserHadLocalIntent && MANUAL_FALLBACK_RE.test(trimmed);
    if (!isStall && !isManualFallback) return;

    const editor = currentEditor();
    if (!editor) return;
    lastRetryAt = now;
    retryCount += 1;
    lastUserHadLocalIntent = false;
    editor.dataset.upbrainInserted = '1';
    setEditorText(editor, CONTINUE_TEXT, true);
    sendEditor(editor);
    toast(`Đã nhắc thực thi trực tiếp qua cầu nối (${retryCount}/3)`);
  }

  let scanTimer = null;
  function scheduleScan() {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      processAgentToolCalls().catch(() => {});
    }, 220);
  }

  function checkLatestAssistantForFallback() {
    if (!state.autoRetry || agentBusy || isAssistantStreaming()) return;
    const assistantNodes = document.querySelectorAll(
      'model-response, message-content, [data-message-author-role="assistant"], .model-response-text, .ds-markdown, .markdown-body',
    );
    if (!assistantNodes.length) return;
    const last = assistantNodes[assistantNodes.length - 1];
    if (last.closest && last.closest('#upbrain-host, ' + USER_TURN_SELECTOR)) return;
    const txt = last.innerText || last.textContent || '';
    if (txt && !txt.includes('⟦UPBRAIN_CALL⟧')) {
      maybeNudgeAssistant(txt);
    }
  }

  function watchConversation() {
    const observer = new MutationObserver((mutations) => {
      let hasCallCandidate = false;
      for (const mutation of mutations) {
        const nodes = [];
        if (mutation.type === 'childList') {
          for (const node of mutation.addedNodes) nodes.push(node);
        } else if (mutation.type === 'characterData') {
          nodes.push(mutation.target);
        }
        for (const node of nodes) {
          const el = node.nodeType === 1 ? node : node.parentElement;
          if (!el || !el.closest) continue;
          if (el.closest('#upbrain-host, [contenteditable="true"], textarea')) continue;
          if (el.closest(USER_TURN_SELECTOR)) continue;
          const text = node.textContent || '';
          if (text.includes('⟦/UPBRAIN_CALL⟧') || text.includes('UPBRAIN_CALL')) {
            hasCallCandidate = true;
          }
        }
      }
      if (hasCallCandidate || state.autoAgent) scheduleScan();
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    setInterval(() => {
      if (state.autoAgent) {
        processAgentToolCalls().catch(() => {});
        checkLatestAssistantForFallback();
      }
    }, 800);
  }

  /* Giao diện DOM thuần — miễn nhiễm 100% với Trusted Types trên Gemini / Google Web Apps */
  function buildPanel() {
    const host = document.createElement('div');
    host.id = 'upbrain-host';
    host.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;font-family:system-ui,sans-serif;font-size:12px;';
    const shadow = host.attachShadow({ mode: 'open' });

    const el = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined) n.textContent = text;
      return n;
    };

    const style = document.createElement('style');
    style.textContent = [
      '.wrap{display:flex;flex-direction:column;align-items:flex-end;gap:8px}',
      '.fab{position:relative;width:42px;height:42px;border-radius:12px;background:#111827;border:1px solid #374151;box-shadow:0 6px 20px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;cursor:pointer;perspective:180px;user-select:none}',
      '.fab:hover{border-color:#7dd3fc}',
      '.die{width:20px;height:20px;position:relative;transform-style:preserve-3d;animation:gyro 5s linear infinite}',
      '@keyframes gyro{0%{transform:rotateX(0deg) rotateY(0deg) rotateZ(0deg)}50%{transform:rotateX(180deg) rotateY(220deg) rotateZ(120deg)}100%{transform:rotateX(360deg) rotateY(360deg) rotateZ(360deg)}}',
      '.f{position:absolute;width:20px;height:20px;background:#1e293b;border:1px solid #7dd3fc;border-radius:4px;display:flex;align-items:center;justify-content:center;color:#e0f2fe;font-size:11px;font-weight:700;box-sizing:border-box}',
      '.f1{transform:translateZ(10px)}.f2{transform:rotateY(180deg) translateZ(10px)}.f3{transform:rotateY(90deg) translateZ(10px)}',
      '.f4{transform:rotateY(-90deg) translateZ(10px)}.f5{transform:rotateX(90deg) translateZ(10px)}.f6{transform:rotateX(-90deg) translateZ(10px)}',
      '.dot{position:absolute;top:-3px;right:-3px;width:9px;height:9px;border-radius:50%;background:#f87171;border:2px solid #111827}',
      '.box{display:none;background:#111827;color:#e5e7eb;border:1px solid #374151;border-radius:10px;padding:10px 12px;width:245px;box-shadow:0 8px 24px rgba(0,0,0,.45);line-height:1.5}',
      '.box.open{display:block}',
      '.title{font-weight:700;color:#7dd3fc;margin-bottom:6px;display:flex;align-items:center;justify-content:space-between}',
      '.close{background:none;border:none;color:#9ca3af;cursor:pointer;padding:0 4px;font-size:14px;line-height:1}',
      '.close:hover{color:#fff}',
      '.ws-row{display:flex;gap:4px;margin:4px 0 6px 0}',
      '.ws-in{flex:1;min-width:0;background:#0f172a;color:#e5e7eb;border:1px solid #374151;border-radius:5px;padding:3px 6px;font-size:11px}',
      '.btns{margin-top:6px;display:flex;gap:4px;flex-wrap:wrap}',
      'button.act{background:#1f2937;color:#e5e7eb;border:1px solid #374151;border-radius:6px;padding:4px 8px;cursor:pointer;font-size:11px}',
      'button.act:hover{background:#374151}',
      'label{display:flex;gap:6px;align-items:center;margin:3px 0;cursor:pointer}',
      '#upbrain-toast{color:#a7f3d0;margin-top:6px;font-size:11px;word-break:break-word}',
      '.credit{margin-top:8px;padding-top:6px;border-top:1px solid #1f2937;color:#9ca3af;font-size:10px;text-align:center}',
    ].join('');
    shadow.appendChild(style);

    const wrap = el('div', 'wrap');
    const panelEl = el('div', 'box');
    panelEl.id = 'upbrainPanel';

    const titleRow = el('div', 'title');
    titleRow.appendChild(el('span', '', 'UpBrain'));
    const closeEl = el('button', 'close', '×');
    closeEl.title = 'Thu gọn';
    titleRow.appendChild(closeEl);
    panelEl.appendChild(titleRow);

    const wsRow = el('div', 'ws-row');
    wsInputNode = document.createElement('input');
    wsInputNode.type = 'text';
    wsInputNode.className = 'ws-in';
    wsInputNode.placeholder = 'Thư mục code (VD: D:\\app)';
    wsInputNode.addEventListener('input', () => {
      wsInputNode.dataset.dirty = '1';
    });
    const btnWs = el('button', 'act', 'Đặt');
    wsRow.append(wsInputNode, btnWs);
    panelEl.appendChild(wsRow);

    const saveWorkspace = () => {
      const val = (wsInputNode.value || '').trim();
      if (!val) return;
      httpRequest('POST', '/api/workspace', { path: val }, 4000)
        .then((res) => {
          if (res && res.ok) {
            wsInputNode.value = res.workspace;
            wsInputNode.dataset.dirty = '';
            if (state.context) {
              state.context.workspace = res.workspace;
              state.context.workspace_files = res.workspace_files || [];
            }
            toast('Workspace: ' + res.workspace);
          } else {
            toast('Lỗi thư mục: ' + ((res && res.error) || 'không tồn tại'));
          }
        })
        .catch(() => toast('Chưa kết nối 17800.'));
    };
    btnWs.addEventListener('click', saveWorkspace);
    wsInputNode.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveWorkspace();
      }
    });

    const mkCheck = (id, labelText, checked) => {
      const lb = el('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = id;
      cb.checked = Boolean(checked);
      lb.appendChild(cb);
      lb.appendChild(document.createTextNode(' ' + labelText));
      panelEl.appendChild(lb);
      return cb;
    };

    const autoPrompt = mkCheck('autoPrompt', 'Tự chèn bộ luật', state.autoPrompt);
    const autoAgent = mkCheck('autoAgent', 'Điều khiển máy', state.autoAgent);
    const autoProvision = mkCheck('autoProvision', 'Thiết lập nền', state.autoProvision);
    const autoRetryEl = mkCheck('autoRetry', 'Tự thử lại', state.autoRetry);
    const keepAwakeEl = mkCheck('keepAwake', 'Giữ máy luôn bật', state.keepAwake);

    const btns = el('div', 'btns');
    const btnPing = el('button', 'act', 'Kiểm tra');
    const btnProvision = el('button', 'act', 'Thiết lập');
    const btnDownload = el('button', 'act', 'Tải script');
    btns.append(btnPing, btnProvision, btnDownload);
    panelEl.appendChild(btns);

    toastNode = el('div');
    toastNode.id = 'upbrain-toast';
    if (state.status) toastNode.textContent = state.status;
    panelEl.appendChild(toastNode);

    panelEl.appendChild(el('div', 'credit', 'Nhà phát triển thượng nguồn: Love-or-tire'));

    const fabEl = el('div', 'fab');
    fabEl.id = 'upbrainFab';
    fabEl.title = 'UpBrain';
    dotNode = el('span', 'dot');
    dotNode.id = 'bridgeDot';
    fabEl.appendChild(dotNode);

    const die = el('div', 'die');
    const faces = [['f f1', '•'], ['f f2', ':'], ['f f3', '⋮'], ['f f4', '∷'], ['f f5', '⁘'], ['f f6', '⁛']];
    for (const [cls, sym] of faces) die.appendChild(el('div', cls, sym));
    fabEl.appendChild(die);

    wrap.append(panelEl, fabEl);
    shadow.appendChild(wrap);
    document.documentElement.appendChild(host);

    fabEl.addEventListener('click', () => panelEl.classList.toggle('open'));
    closeEl.addEventListener('click', () => panelEl.classList.remove('open'));

    const syncKeepAwake = (enabled, showMsg = true) => {
      httpRequest('POST', '/api/keep-awake', { enabled }, 4000)
        .then((res) => {
          setBridgeBadge(true);
          if (showMsg) toast(res && res.enabled ? 'Đã bật giữ máy luôn sáng' : 'Đã tắt giữ máy luôn bật');
        })
        .catch(() => {
          if (showMsg) toast('Chưa kết nối 17800.');
        });
    };

    autoPrompt.addEventListener('change', () => {
      state.autoPrompt = autoPrompt.checked;
      setValue('upbrain_auto_prompt', state.autoPrompt);
    });
    autoAgent.addEventListener('change', () => {
      state.autoAgent = autoAgent.checked;
      setValue('upbrain_auto_agent', state.autoAgent);
      toast(state.autoAgent ? 'Đã bật điều khiển máy' : 'Đã tắt điều khiển máy');
    });
    autoRetryEl.addEventListener('change', () => {
      state.autoRetry = autoRetryEl.checked;
      setValue('upbrain_auto_retry', state.autoRetry);
      toast(state.autoRetry ? 'Đã bật tự thử lại' : 'Đã tắt tự thử lại');
    });
    autoProvision.addEventListener('change', () => {
      state.autoProvision = autoProvision.checked;
      setValue('upbrain_auto_provision', state.autoProvision);
      if (state.autoProvision && IS_WINDOWS) requestProvision();
    });
    keepAwakeEl.addEventListener('change', () => {
      state.keepAwake = keepAwakeEl.checked;
      setValue('upbrain_keep_awake', state.keepAwake);
      syncKeepAwake(state.keepAwake, true);
    });
    if (state.keepAwake) {
      setTimeout(() => syncKeepAwake(true, false), 1200);
    }
    btnPing.addEventListener('click', async () => {
      const ok = await pingBridge();
      toast(ok ? 'ĐANG KẾT NỐI: ' + ((state.context && state.context.workspace) || '127.0.0.1:17800') : 'Chưa thấy server 17800.');
    });
    btnProvision.addEventListener('click', () => requestProvision(true));
    btnDownload.addEventListener('click', () => {
      downloadScript().catch((error) => toast('Lỗi: ' + (error && error.message ? error.message : error)));
    });
  }

  function boot() {
    try {
      if (document.getElementById('upbrain-host')) return;
      buildPanel();
      watchConversation();
      pingBridge();
      setInterval(pingBridge, 5000);
      if (IS_WINDOWS && state.autoProvision) {
        setTimeout(requestProvision, 800);
      }
    } catch {
      /* không để lỗi giao diện phá trang chat */
    }
  }
  if (document.body) {
    boot();
  } else {
    window.addEventListener('DOMContentLoaded', boot, { once: true });
  }
})();
