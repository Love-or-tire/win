// ==UserScript==
// @name         UpBrain cho chat web (bản thường)
// @namespace    https://upbrain.local
// @version      2.0.0
// @description  Chèn bộ luật UpBrain vào khung chat web. Bản thường: không còn phần thiết lập nền.
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://claude.ai/*
// @match        https://gemini.google.com/*
// @match        https://grok.com/*
// @match        https://antigravity.google/*
// @match        https://*.antigravity.google/*
// @match        http://127.0.0.1:17800/*
// @match        http://localhost:17800/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// ==/UserScript==

/* UpBrain bản thường — sinh tự động từ scripts/userscript.clean.template.js. */
(function () {
  'use strict';

  const PROMPT_LITE = __PROMPT_LITE__;
  const PROMPT_SHORT = __PROMPT_SHORT__;
  const EDITABLE_SELECTOR = 'textarea, [contenteditable="true"], [contenteditable=""]';
  const SEND_SELECTOR = 'button[data-testid="send-button"], button[aria-label*="Send" i], button[aria-label*="Gửi" i], button[aria-label*="Submit" i], button[type="submit"]';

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
  let state = { autoPrompt: getValue('upbrain_auto_prompt', true) };

  function toast(message) {
    if (toastNode) toastNode.textContent = message;
  }

  function insertPrefix(editor) {
    if (!state.autoPrompt || !editor) return;
    if (editor.dataset.upbrainInserted === '1') return;
    const text = editor.textContent || editor.value || '';
    if (text.includes('⟦UpBrain⟧')) return;
    const conversationKey = 'upbrain_sent:' + location.pathname;
    let sent = false;
    try {
      sent = sessionStorage.getItem(conversationKey) === '1';
    } catch {
      sent = false;
    }
    const body = sent ? PROMPT_SHORT : PROMPT_LITE;
    const prefix = '⟦UpBrain⟧\n' + body + '\n⟦/UpBrain⟧\n\n';
    try {
      editor.focus();
      const ok = document.execCommand && document.execCommand('insertText', false, prefix);
      if (!ok) {
        if (typeof editor.value === 'string') {
          editor.setRangeText(prefix, editor.selectionStart ?? 0, editor.selectionStart ?? 0, 'end');
          editor.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          editor.textContent = prefix + editor.textContent;
          editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: prefix }));
        }
      }
      editor.dataset.upbrainInserted = '1';
      try {
        sessionStorage.setItem(conversationKey, '1');
      } catch {
        /* bỏ qua */
      }
    } catch {
      /* không để lỗi của userscript phá trang */
    }
  }

  function currentEditor() {
    const active = document.activeElement;
    if (active && active.matches && active.matches(EDITABLE_SELECTOR)) return active;
    return document.querySelector(EDITABLE_SELECTOR);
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
    shadow.innerHTML = `
      <style>
        .box{background:#111827;color:#e5e7eb;border:1px solid #374151;border-radius:10px;padding:10px 12px;max-width:230px;box-shadow:0 8px 24px rgba(0,0,0,.35);line-height:1.5}
        .title{font-weight:700;color:#7dd3fc;margin-bottom:6px}
        label{display:flex;gap:6px;align-items:center;margin:3px 0}
        #upbrain-toast{color:#a7f3d0;margin-top:6px;word-break:break-word}
        .muted{color:#9ca3af}
      </style>
      <div class="box">
        <div class="title">UpBrain <span class="muted">v2.0.0</span></div>
        <label><input type="checkbox" id="autoPrompt" ${state.autoPrompt ? 'checked' : ''}> Tự chèn bộ luật</label>
        <div id="upbrain-toast" class="muted">Sẵn sàng</div>
      </div>`;
    document.documentElement.appendChild(host);
    toastNode = shadow.getElementById('upbrain-toast');
    const autoPrompt = shadow.getElementById('autoPrompt');
    autoPrompt.addEventListener('change', () => {
      state.autoPrompt = autoPrompt.checked;
      setValue('upbrain_auto_prompt', state.autoPrompt);
      toast(state.autoPrompt ? 'Đã bật tự chèn' : 'Đã tắt tự chèn');
    });
  } catch {
    /* không để lỗi giao diện phá trang chat */
  }
})();
