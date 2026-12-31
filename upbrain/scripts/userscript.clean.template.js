// ==UserScript==
// @name         UpBrain Agent Bridge cho chat web (bản thường)
// @namespace    https://upbrain.local
// @version      2.4.0
// @description  Biến mọi AI bản chat miễn phí thành Agent điều khiển máy cục bộ (sửa file, chạy shell, thao tác màn hình/chuột, gỡ lỗi Chrome) + bộ luật UpBrain.
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://claude.ai/*
// @match        https://gemini.google.com/*
// @match        https://aistudio.google.com/*
// @match        https://grok.com/*
// @match        https://x.com/i/grok*
// @match        https://chat.deepseek.com/*
// @match        https://www.perplexity.ai/*
// @match        https://poe.com/*
// @match        https://copilot.microsoft.com/*
// @match        https://chat.qwen.ai/*
// @match        https://chat.mistral.ai/*
// @match        https://huggingface.co/chat/*
// @match        https://www.kimi.com/*
// @match        https://kimi.moonshot.cn/*
// @match        https://antigravity.google/*
// @match        https://*.antigravity.google/*
// @match        http://127.0.0.1:17800/*
// @match        http://localhost:17800/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==

/* UpBrain bản thường — sinh tự động từ scripts/userscript.clean.template.js. */
(function () {
  'use strict';

  const PROMPT_LITE = __PROMPT_LITE__;
  const PROMPT_SHORT = __PROMPT_SHORT__;
  const SERVER = 'http://127.0.0.1:17800';
  const EDITABLE_SELECTOR = 'textarea, [contenteditable="true"], [contenteditable=""]';
  const SEND_SELECTOR =
    'button[data-testid="send-button"], button[aria-label*="Send" i], button[aria-label*="Gửi" i], button[aria-label*="Submit" i], button.send-button, button[type="submit"]';
  const STOP_SELECTOR =
    'button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="Dừng" i]';
  const USER_TURN_SELECTOR =
    '[data-message-author-role="user"], [data-testid*="user-message"], [class*="user-message"], .user-turn, user-query, .query-text, .query-content';
  const CALL_BLOCK_RE = /⟦UPBRAIN_CALL⟧\s*([\s\S]*?)\s*⟦\/UPBRAIN_CALL⟧/g;
  let ttPolicy = null;
  try {
    if (window.trustedTypes && window.trustedTypes.createPolicy) {
      ttPolicy = window.trustedTypes.defaultPolicy || window.trustedTypes.createPolicy('upbrain-clean-ui', { createHTML: (s) => s });
    }
  } catch {
    /* bỏ qua */
  }
  const safeHtml = (html) => (ttPolicy && ttPolicy.createHTML ? ttPolicy.createHTML(html) : html);

  const MAX_AGENT_STEPS = 15;
  let agentStepCount = 0;
  let agentBusy = false;
  const executedCallHashes = new Set();

  const getValue = (key, fallback) => {
    try {
      return typeof GM_getValue === 'function' ? GM_getValue(key, fallback) : fallback;
    } catch {
      return fallback;
    }
  };
  const setValue = (key, value) => {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(key, value);
    } catch {
      /* bỏ qua */
    }
  };

  let toastNode = null;
  let dotNode = null;
  let state = {
    autoPrompt: getValue('upbrain_auto_prompt', true),
    autoAgent: getValue('upbrain_auto_agent', true),
  };

  function toast(message) {
    if (toastNode) toastNode.textContent = message;
  }

  function setBridgeBadge(online) {
    if (dotNode) dotNode.style.background = online ? '#34d399' : '#f87171';
  }

  function httpRequest(method, path, bodyObj, timeout = 35000) {
    const url = SERVER + path;
    const body = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;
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
          onerror: () => reject(new Error('Không kết nối được server 127.0.0.1:17800')),
          ontimeout: () => reject(new Error('Quá thời gian chờ tool cục bộ')),
        });
        return;
      }
      fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body,
      })
        .then((r) => r.json())
        .then(resolve)
        .catch(reject);
    });
  }

  async function pingBridge() {
    try {
      const d = await httpRequest('GET', '/api/health', undefined, 2500);
      setBridgeBadge(Boolean(d && d.ok));
      return Boolean(d && d.ok);
    } catch {
      setBridgeBadge(false);
      return false;
    }
  }

  function currentEditor() {
    const active = document.activeElement;
    if (active && active.matches && active.matches(EDITABLE_SELECTOR)) return active;
    return document.querySelector(EDITABLE_SELECTOR);
  }

  function setEditorText(editor, text, replace = false) {
    if (!editor) return false;
    editor.focus();
    if (replace) {
      if (typeof editor.value === 'string') {
        editor.value = text;
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      }
      editor.textContent = text;
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
      return true;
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

  function insertPrefix(editor) {
    if (!state.autoPrompt || !editor) return;
    if (editor.dataset.upbrainInserted === '1') return;
    const text = editor.textContent || editor.value || '';
    if (text.includes('⟦UpBrain⟧') || text.includes('⟦UPBRAIN_RESULT⟧')) return;
    agentStepCount = 0;
    const conversationKey = 'upbrain_sent:' + location.pathname;
    let sent = false;
    try {
      sent = sessionStorage.getItem(conversationKey) === '1';
    } catch {
      sent = false;
    }
    const body = sent ? PROMPT_SHORT : PROMPT_LITE;
    const fullText = '⟦UpBrain⟧\n' + body + '\n⟦/UpBrain⟧\n\nYÊU CẦU CỦA NGƯỜI DÙNG (hãy thực thi ngay bằng khối ⟦UPBRAIN_CALL⟧ nếu liên quan tới tệp/lệnh/màn hình/Chrome trên máy):\n' + text;
    try {
      setEditorText(editor, fullText, true);
      editor.dataset.upbrainInserted = '1';
      try {
        sessionStorage.setItem(conversationKey, '1');
      } catch {
        /* bỏ qua */
      }
    } catch {
      /* bỏ qua */
    }
  }

  function sendEditor(editor) {
    if (!editor) return false;
    let tries = 0;
    const attempt = () => {
      tries += 1;
      const candidates = Array.from(document.querySelectorAll(SEND_SELECTOR));
      const button = candidates.find((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
      });
      if (button) {
        button.click();
        return;
      }
      if (tries < 6) {
        setTimeout(attempt, 150);
        return;
      }
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
    };
    setTimeout(attempt, 220);
    return true;
  }

  function extractPendingToolCalls() {
    const found = [];
    const seenInScan = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.id === 'upbrain-host') continue;
      if (node.matches && node.matches(EDITABLE_SELECTOR)) continue;
      if (node.closest && node.closest('#upbrain-host, textarea, [contenteditable="true"], ' + USER_TURN_SELECTOR)) continue;
      if (node.children && node.children.length > 0 && Array.from(node.children).some((ch) => (ch.textContent || '').includes('⟦/UPBRAIN_CALL⟧'))) continue;
      const txt = node.textContent || '';
      if (!txt.includes('⟦UPBRAIN_CALL⟧') || !txt.includes('⟦/UPBRAIN_CALL⟧')) continue;
      if (txt.includes('# UPBRAIN — BỘ LUẬT VẬN HÀNH') || txt.includes('⟦UpBrain⟧')) continue;
      CALL_BLOCK_RE.lastIndex = 0;
      let match;
      while ((match = CALL_BLOCK_RE.exec(txt)) !== null) {
        const rawJson = match[1].trim();
        if (!rawJson.startsWith('{') || rawJson.includes('tên_công_cụ') || rawJson.includes('upbrain_fs|upbrain_shell')) continue;
        let parsed;
        try {
          parsed = JSON.parse(rawJson);
        } catch {
          continue;
        }
        const tool = String(parsed.tool || parsed.name || '').trim();
        if (!tool) continue;
        const args = parsed.args ?? parsed.arguments ?? {};
        const key = `${tool}::${JSON.stringify(args)}`;
        if (executedCallHashes.has(key) || seenInScan.has(key)) continue;
        seenInScan.add(key);
        found.push({ key, tool, args });
      }
    }
    return found;
  }

  async function processAgentToolCalls() {
    if (!state.autoAgent || agentBusy || document.querySelector(STOP_SELECTOR)) return;
    const calls = extractPendingToolCalls();
    if (!calls.length) return;
    if (agentStepCount >= MAX_AGENT_STEPS) {
      for (const c of calls) executedCallHashes.add(c.key);
      toast(`Đã dừng sau ${MAX_AGENT_STEPS} bước liên tiếp.`);
      return;
    }
    agentBusy = true;
    try {
      const results = [];
      for (const call of calls.slice(0, 4)) {
        executedCallHashes.add(call.key);
        agentStepCount += 1;
        toast(`Đang chạy [${agentStepCount}/${MAX_AGENT_STEPS}]: ${call.tool}...`);
        try {
          const res = await httpRequest('POST', '/api/tool', { tool: call.tool, args: call.args }, 60000);
          setBridgeBadge(true);
          const outText = res.ok ? String(res.text || '(thành công)') : `LỖI: ${res.error || 'không rõ'}`;
          results.push(`⟦UPBRAIN_RESULT tool="${call.tool}" ok="${Boolean(res.ok)}"⟧\n${outText.slice(0, 9000)}\n⟦/UPBRAIN_RESULT⟧`);
        } catch (err) {
          setBridgeBadge(false);
          results.push(`⟦UPBRAIN_RESULT tool="${call.tool}" ok="false"⟧\nLỗi kết nối 127.0.0.1:17800: ${err?.message || err}\n⟦/UPBRAIN_RESULT⟧`);
        }
      }
      if (results.length) {
        const editor = currentEditor();
        if (editor) {
          editor.dataset.upbrainInserted = '1';
          setEditorText(
            editor,
            results.join('\n\n') + '\nTiếp tục thực hiện yêu cầu dựa trên kết quả thật ở trên.',
            true,
          );
          sendEditor(editor);
        }
      }
    } finally {
      setTimeout(() => {
        agentBusy = false;
      }, 600);
    }
  }

  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.isComposing) return;
      const target = event.target;
      if (!target || !target.matches || !target.matches(EDITABLE_SELECTOR)) return;
      insertPrefix(target);
    },
    true,
  );

  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (!target.closest(SEND_SELECTOR)) return;
      insertPrefix(currentEditor());
    },
    true,
  );

  document.addEventListener(
    'input',
    (event) => {
      const target = event.target;
      if (!target || !target.matches || !target.matches(EDITABLE_SELECTOR)) return;
      const text = target.textContent || target.value || '';
      if (!text.includes('⟦UpBrain⟧')) target.dataset.upbrainInserted = '';
    },
    true,
  );

  try {
    const host = document.createElement('div');
    host.id = 'upbrain-host';
    host.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;font-family:system-ui,sans-serif;font-size:12px;';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = safeHtml(`
      <style>
        .box{background:#111827;color:#e5e7eb;border:1px solid #374151;border-radius:10px;padding:10px 12px;max-width:250px;box-shadow:0 8px 24px rgba(0,0,0,.35);line-height:1.5}
        .title{font-weight:700;color:#7dd3fc;margin-bottom:6px;display:flex;align-items:center;gap:6px}
        .dot{width:8px;height:8px;border-radius:50%;background:#f87171;display:inline-block}
        label{display:flex;gap:6px;align-items:center;margin:3px 0}
        #upbrain-toast{color:#a7f3d0;margin-top:6px;word-break:break-word}
        .muted{color:#9ca3af}
      </style>
      <div class="box">
        <div class="title"><span class="dot" id="bridgeDot"></span>UpBrain <span class="muted">v2.1.0</span></div>
        <label><input type="checkbox" id="autoPrompt" ${state.autoPrompt ? 'checked' : ''}> Tự chèn bộ luật</label>
        <label><input type="checkbox" id="autoAgent" ${state.autoAgent ? 'checked' : ''}> Cầu nối điều khiển máy (Free AI)</label>
        <div id="upbrain-toast" class="muted">Sẵn sàng</div>
      </div>`);
    document.documentElement.appendChild(host);
    toastNode = shadow.getElementById('upbrain-toast');
    dotNode = shadow.getElementById('bridgeDot');
    const autoPrompt = shadow.getElementById('autoPrompt');
    const autoAgent = shadow.getElementById('autoAgent');
    autoPrompt.addEventListener('change', () => {
      state.autoPrompt = autoPrompt.checked;
      setValue('upbrain_auto_prompt', state.autoPrompt);
    });
    autoAgent.addEventListener('change', () => {
      state.autoAgent = autoAgent.checked;
      setValue('upbrain_auto_agent', state.autoAgent);
    });
    pingBridge();
    setInterval(pingBridge, 10000);
    setInterval(() => {
      if (state.autoAgent) processAgentToolCalls().catch(() => {});
    }, 1500);
  } catch {
    /* không để lỗi giao diện phá trang chat */
  }
})();
