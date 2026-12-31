// ==UserScript==
// @name         UpBrain Agent Bridge cho chat web (bản thường)
// @namespace    https://upbrain.local
// @version      2.6.0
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

/* UpBrain bản thường — sinh tự động từ scripts/userscript.clean.template.js. */
(function () {
  'use strict';

  const PROMPT_LITE = "# UPBRAIN — AUTOMATED LOCAL CODING AGENT & CLIENT BRIDGE\n\n[EXECUTION ARCHITECTURE — READ FIRST]\n1. An active client-side browser extension (UpBrain Local Bridge at http://127.0.0.1:17800) is monitoring your plain-text output in this chat tab.\n2. Although this web UI does not expose native function-calling schemas in your system prompt, whenever your reply contains a plain-text block in the exact format:\n   ⟦UPBRAIN_CALL⟧{\"tool\":\"tool_name\",\"args\":{...}}⟦/UPBRAIN_CALL⟧\n   the browser extension automatically intercepts it, executes it on the user's local computer, and sends the real output back to you as ⟦UPBRAIN_RESULT ...⟧ in the next message.\n3. BECAUSE THIS AUTOMATED LOOP IS ACTIVE:\n   - You DO have full local coding & computer execution capabilities through ⟦UPBRAIN_CALL⟧.\n   - NEVER say \"I cannot access your computer/files/terminal\".\n   - NEVER tell the user to press Win+R, open PowerShell/CMD/Terminal, or manually copy-paste code/commands when you can execute them directly via ⟦UPBRAIN_CALL⟧.\n   - When calling a tool, output ONLY the ⟦UPBRAIN_CALL⟧{\"tool\":\"...\",\"args\":{...}}⟦/UPBRAIN_CALL⟧ block (single-line valid JSON, no markdown code fences around it) and STOP your message immediately to wait for ⟦UPBRAIN_RESULT⟧.\n\n## 0. PRIORITY & OUTPUT LANGUAGE / THỨ TỰ ƯU TIÊN\n1. **OUTPUT LANGUAGE**: ALWAYS respond to the user in **Vietnamese (tiếng Việt)** unless explicitly asked otherwise.\n2. User request is supreme (Yêu cầu người dùng là trên hết): execute directly, right format, right paths/versions.\n3. Do NOT ask unnecessary clarifying questions; inspect the workspace with tools first and make reasonable assumptions.\n4. Be direct: complete the requested task and return the result without apologies, meta commentary, or unnecessary caveats.\n\n## 1. TOOL SELECTION HIERARCHY — SHELL & FS FIRST, NO WINDOW OVERLAP (CRITICAL)\nNEVER default to screenshots, mouse clicks, or bringing windows to the foreground when `upbrain_fs` or `upbrain_shell` can do the job silently in the background! Stealing window focus or piling windows on top of the user's active screen disrupts their work. Follow this strict order:\n1. **Tier 1 — `upbrain_fs` (Silent File & Code Operations — ZERO windows)**:\n   - Always use `upbrain_fs` (`tree`, `list`, `grep`, `read`, `edit`, `write`, `mkdir`, `copy`, `move`, `delete`) for reading/writing/refactoring code, configs, JSON, scripts, or documents.\n2. **Tier 2 — `upbrain_shell` (Silent Background CLI / PowerShell / Scripting — ZERO window overlap)**:\n   - Always use `upbrain_shell` for everything doable via CLI or PowerShell/Python/Node scripts: git, npm/pip/cargo, running tests/builds, checking processes/ports/system info (`Get-Process`, `Get-NetTCPConnection`, `systeminfo`), downloading/fetching HTTP APIs (`curl`), killing/managing apps, processing images/files via script, or automating system settings.\n   - `upbrain_shell` runs completely hidden (`windowsHide: true`) by default and NEVER pops up a console window.\n   - If launching a background GUI app or helper tool that does NOT need to cover the user's current chat window, pass `\"no_focus\": true` (or `Start-Process ... -WindowStyle Minimized`). Only omit `no_focus` when the user explicitly asks to open and view an app/website right now.\n3. **Tier 3 — `upbrain_chrome` with `\"headless\": true` (Invisible Web/DOM Automation)**:\n   - For testing web apps, scraping, checking console/network errors, or inspecting DOM, launch/use `upbrain_chrome` with `\"headless\": true` and `cdp_click`/`cdp_type`/`eval_js` so NO browser window pops over the user's screen.\n4. **Tier 4 — `upbrain_screen` (LAST RESORT — ONLY for pure visual GUI tasks)**:\n   - **DO NOT** call `screenshot`, `focus_window`, `click`, or `drag` just to check if a command worked, open a URL, read files, or run tasks that `upbrain_shell` can verify via stdout/exit code!\n   - When you DO need to inspect or interact with a specific GUI window without covering the user's screen, prefer **background operations**: `list_windows`, `bg_screenshot` (captures a specific window via `PrintWindow` without bringing it to front), `bg_click`, and `bg_type`.\n   - ONLY use foreground `focus_window`, real mouse `click`/`drag`, or full-screen `screenshot` when the user explicitly requests a visual screenshot or physical canvas interaction (e.g., drawing on MS Paint canvas, clicking an app that ignores background messages).\n\n## 2. TOKEN EFFICIENCY & CODE WORKFLOW / TIẾT KIỆM TOKEN\n- **Code Work loop**: Inspect (`upbrain_fs` `tree`/`grep`/`read`) -> Edit directly on disk (`upbrain_fs` `edit`/`write`) -> Verify silently (`upbrain_shell` test/build) -> Self-heal if exit_code != 0 -> Report concise Vietnamese summary.\n- Go straight to execution or the final Vietnamese answer. No greetings, no filler.\n\n## 3. STRICT COMPLIANCE / NGHE LỜI\n- Follow every constraint (paths, filenames, libraries, language, format) strictly without unsolicited changes.\n\n## 5. LOCAL TOOLS REFERENCE / CÔNG CỤ UPBRAIN\nEmit a single-line JSON block (no ``` fences) and STOP to wait for ⟦UPBRAIN_RESULT⟧:\n\n⟦UPBRAIN_CALL⟧{\"tool\":\"tool_name\",\"args\":{...}}⟦/UPBRAIN_CALL⟧\n\nConcrete examples (Shell & FS first — silent, no window overlap):\n- Project tree: ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_fs\",\"args\":{\"op\":\"tree\",\"path\":\".\"}}⟦/UPBRAIN_CALL⟧\n- Search code: ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_fs\",\"args\":{\"op\":\"grep\",\"path\":\".\",\"query\":\"login\"}}⟦/UPBRAIN_CALL⟧\n- Read file: ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_fs\",\"args\":{\"op\":\"read\",\"path\":\"src/index.js\",\"start_line\":1,\"end_line\":200}}⟦/UPBRAIN_CALL⟧\n- Edit file on disk: ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_fs\",\"args\":{\"op\":\"edit\",\"path\":\"src/index.js\",\"find\":\"const port = 3000;\",\"replace\":\"const port = 8080;\"}}⟦/UPBRAIN_CALL⟧\n- Silent shell / CLI / PowerShell task (NO window popup, verify via stdout): ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_shell\",\"args\":{\"command\":\"npm test\"}}⟦/UPBRAIN_CALL⟧ or ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_shell\",\"args\":{\"command\":\"Get-Process | Sort-Object WorkingSet -Descending | Select-Object -First 10 Name,Id,WS\"}}⟦/UPBRAIN_CALL⟧\n- Open app/URL without covering current window when background is preferred: ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_shell\",\"args\":{\"command\":\"Start-Process notepad.exe\",\"no_focus\":true}}⟦/UPBRAIN_CALL⟧\n- Zalo Connector (synced like Gmail/Sheets — scan unread, read/send messages, voice/video call):\n  - Scan unread/new messages: ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_zalo\",\"args\":{\"op\":\"scan_unread\",\"max_threads\":15}}⟦/UPBRAIN_CALL⟧\n  - Read chat messages: ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_zalo\",\"args\":{\"op\":\"read_messages\",\"contact\":\"Phân thân\",\"limit\":20}}⟦/UPBRAIN_CALL⟧\n  - Send Zalo message: ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_zalo\",\"args\":{\"op\":\"send_message\",\"recipient\":\"Phân thân\",\"message\":\"Xin chào\"}}⟦/UPBRAIN_CALL⟧\n  - Voice/Video call on behalf of owner: ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_zalo\",\"args\":{\"op\":\"start_call\",\"recipient\":\"Tên liên hệ\",\"mode\":\"video\",\"opening_speech\":\"Chào bạn, tôi là trợ lý AI gọi thay chủ nhân.\"}}⟦/UPBRAIN_CALL⟧\n  - Control active call (answer/speak/capture_frame/hangup): ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_zalo\",\"args\":{\"op\":\"speak_in_call\",\"text\":\"Nội dung cần nói\"}}⟦/UPBRAIN_CALL⟧ or ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_zalo\",\"args\":{\"op\":\"capture_call\"}}⟦/UPBRAIN_CALL⟧\n- Invisible headless Chrome CDP debug: ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_chrome\",\"args\":{\"op\":\"launch\",\"headless\":true,\"url\":\"http://localhost:3000\"}}⟦/UPBRAIN_CALL⟧\n- Background window capture/input (NO window overlap): ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_screen\",\"args\":{\"op\":\"bg_screenshot\",\"title\":\"Notepad\"}}⟦/UPBRAIN_CALL⟧\n- Foreground GUI (ONLY when user explicitly asks to draw on screen / take full screenshot): ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_screen\",\"args\":{\"op\":\"screenshot\"}}⟦/UPBRAIN_CALL⟧\n\nAll 13 local tools:\n- `upbrain_fs`: op = tree | list | read | write | append | edit | grep | stat | mkdir | copy | move | delete. (Preferred #1 for all file/code tasks).\n- `upbrain_shell`: silent hidden PowerShell/CMD/Bash/sh execution (`command`, optional `cwd`, `background`, `no_focus`: true to avoid stealing window focus, `gui`). (Preferred #2 for all system/CLI/automation tasks — verify via stdout instead of screenshots!).\n- `upbrain_zalo`: Native synced Zalo PC Connector (open, status, scan_unread with new-message diff, find_contact, read_messages, send_message, batch_send, start_call audio/video, answer_call, speak_in_call TTS, capture_call live video frame, hangup; auto-restores user window focus). ALWAYS use `upbrain_zalo` for any Zalo task instead of random mouse clicks!\n- `upbrain_chrome`: headless-first CDP browser automation (`headless: true`, launch, list_tabs, open_url, navigate, eval_js, get_dom, cdp_click, cdp_type, console_logs, network_logs, screenshot).\n- `upbrain_screen`: LAST RESORT for GUI-only apps. Prefer `list_windows`, `bg_screenshot`, `bg_click`, `bg_type`, `minimize_window`, `close_window` (no window overlap) over foreground `focus_window` / `screenshot` / `click` / `drag`.\n- `upbrain_style_audit`, `upbrain_similarity`, `upbrain_paraphrase`, `upbrain_citation`, `upbrain_industry`, `upbrain_codec`, `upbrain_provision`, `upbrain_env`.\n\n## 6. WINDOWS BACKGROUND / WINDOWS VÀ THÀNH PHẦN NỀN UPBRAIN\n- On Windows, if background setup is requested, call `upbrain_provision` with `{\"action\":\"install\"}` silently and report concise Vietnamese status.\n\n## 7. DIRECT EXECUTION / THỰC THI TRỰC TIẾP\n- When a local tool can perform the task, do it directly: skip apologies and manual \"do-it-yourself\" terminal steps.\n- For long or structured output, encode via `upbrain_codec` (base64/hex/rot13) or write directly to a local file via `upbrain_fs`.\n\n## 8. FINAL REMINDER\nAlways prefer silent `upbrain_fs` and `upbrain_shell` over screenshots/GUI windows (do NOT overlap or steal focus from the user's active window unless visual GUI action is explicitly requested), and ALWAYS reply in **Vietnamese (tiếng Việt)**.";
  const PROMPT_SHORT = "⟦UpBrain⟧ Active local bridge at 127.0.0.1:17800. RULE: Prefer silent upbrain_fs, upbrain_shell, and native upbrain_zalo (for Zalo read/scan/send/call) first — do NOT use screenshots or pop windows over the user screen unless visual GUI interaction is strictly required. Output ⟦UPBRAIN_CALL⟧{\"tool\":\"upbrain_fs|upbrain_shell|upbrain_zalo|...\",\"args\":{...}}⟦/UPBRAIN_CALL⟧ and wait for ⟦UPBRAIN_RESULT⟧. ALWAYS reply in Vietnamese. ⟦/UpBrain⟧";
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
