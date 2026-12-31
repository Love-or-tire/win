/**
 * Trình kết nối Zalo PC thông minh cho UpBrain (`upbrain_zalo`).
 * Hoạt động như connector đồng bộ (tương tự Gmail / Google Sheets) cho mọi AI Web & Desktop:
 *   - Tự mở Zalo từ khay hệ thống (`second-instance`)
 *   - Quét tin nhắn chưa đọc & so sánh diff với bản chụp trước (`~/.upbrain/zalo_snapshot.json`)
 *   - Tìm liên hệ xác định (0–100 điểm), đọc hội thoại `#messageView`
 *   - Gửi tin đơn / hàng loạt có chốt kiểm tra kép (`#header` + ô nhập)
 *   - Gọi thoại / Video call (`#headerBtns` + `ZaloCall.exe`), nghe máy, nói TTS thay chủ nhân, chụp khung hình video call cho AI nhìn, cúp máy
 *   - Mặc định tự trả lại cửa sổ người dùng đang làm việc (`restore_focus: true`) để không đè màn hình.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HELPER_PS1 = path.join(ROOT, 'scripts', 'zalo-bridge.ps1');
const SNAPSHOT_FILE = path.join(os.homedir(), '.upbrain', 'zalo_snapshot.json');

function loadSnapshot() {
  try {
    if (fs.existsSync(SNAPSHOT_FILE)) {
      return JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
    }
  } catch {
    /* bỏ qua */
  }
  return { threads: {}, updated_at: null };
}

function saveSnapshot(threads) {
  try {
    fs.mkdirSync(path.dirname(SNAPSHOT_FILE), { recursive: true });
    const map = {};
    for (const t of threads) {
      if (t && t.contact_or_group) {
        map[t.contact_or_group] = {
          last_time: t.last_time || '',
          preview: t.preview || '',
          has_unread_indicator: Boolean(t.has_unread_indicator),
        };
      }
    }
    fs.writeFileSync(
      SNAPSHOT_FILE,
      JSON.stringify({ threads: map, updated_at: new Date().toISOString() }, null, 2),
      'utf8',
    );
  } catch {
    /* bỏ qua */
  }
}

function runZaloHelper(action, payload = {}, timeoutMs = 45000) {
  if (process.platform !== 'win32') {
    return {
      ok: false,
      error: 'Trình kết nối Zalo PC cục bộ hiện hỗ trợ Windows (Zalo Desktop).',
    };
  }
  if (!fs.existsSync(HELPER_PS1)) {
    return {
      ok: false,
      error: `Thiếu tệp cầu nối Zalo: ${HELPER_PS1}`,
    };
  }
  const payloadJson = JSON.stringify(payload);
  let stdout = '';
  try {
    stdout = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        HELPER_PS1,
        '-Action',
        action,
        '-PayloadJson',
        payloadJson,
      ],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
    );
  } catch (err) {
    const out = String(err?.stdout || '');
    const errText = String(err?.stderr || err?.message || err);
    if (out.includes('===ZALO_JSON_START===')) {
      stdout = out;
    } else {
      return { ok: false, error: `Lỗi chạy zalo-bridge.ps1: ${errText.slice(0, 600)}` };
    }
  }

  const startTag = '===ZALO_JSON_START===';
  const endTag = '===ZALO_JSON_END===';
  const sIdx = stdout.indexOf(startTag);
  const eIdx = stdout.indexOf(endTag);
  if (sIdx === -1 || eIdx === -1 || eIdx <= sIdx) {
    return { ok: false, error: `Phản hồi không đúng định dạng JSON: ${stdout.slice(0, 400)}` };
  }
  const raw = stdout.slice(sIdx + startTag.length, eIdx).trim();
  try {
    return JSON.parse(raw);
  } catch {
    return { ok: false, error: `Không giải mã được JSON từ Zalo helper: ${raw.slice(0, 400)}` };
  }
}

export async function executeZalo(args = {}) {
  const op = String(args.op || 'status').toLowerCase().trim();
  const restoreFocus = args.restore_focus !== undefined ? Boolean(args.restore_focus) : !['open', 'start_call'].includes(op);

  if (op === 'status') {
    const res = runZaloHelper('status', {
      focus_window: args.focus_window === true,
      restore_focus: restoreFocus,
    });
    return { text: JSON.stringify(res, null, 2) };
  }

  if (op === 'open') {
    if (args.contact || args.query || args.recipient) {
      const q = String(args.contact || args.query || args.recipient);
      const res = runZaloHelper('find_contact', { query: q, open_chat: true, restore_focus: false });
      return { text: JSON.stringify(res, null, 2) };
    }
    const res = runZaloHelper('status', { focus_window: true, restore_focus: false });
    return { text: JSON.stringify(res, null, 2) };
  }

  if (op === 'scan_unread' || op === 'inbox' || op === 'list_chats') {
    const maxThreads = Math.max(1, Math.min(30, Number(args.max_threads || 15)));
    const prev = loadSnapshot();
    const res = runZaloHelper('scan_unread', { max_threads: maxThreads, restore_focus: restoreFocus });
    if (res && res.ok && Array.isArray(res.threads)) {
      const diffNew = [];
      for (const t of res.threads) {
        const old = prev.threads?.[t.contact_or_group];
        const changed = !old || old.preview !== t.preview || old.last_time !== t.last_time;
        if (t.has_unread_indicator || (prev.updated_at && changed)) {
          diffNew.push({
            contact_or_group: t.contact_or_group,
            last_time: t.last_time,
            preview: t.preview,
            has_unread_indicator: Boolean(t.has_unread_indicator),
            changed_since_last_scan: changed,
          });
        }
      }
      saveSnapshot(res.threads);
      res.new_or_unread_count = diffNew.length;
      res.new_or_unread = diffNew;
      res.previous_scan_at = prev.updated_at;
    }
    return { text: JSON.stringify(res, null, 2) };
  }

  if (op === 'find_contact') {
    const query = String(args.query || args.contact || args.recipient || '').trim();
    if (!query) throw new Error('op="find_contact" cần truyền "query" (tên liên hệ hoặc SĐT).');
    const res = runZaloHelper('find_contact', {
      query,
      open_chat: args.open_chat !== false,
      restore_focus: restoreFocus,
    });
    return { text: JSON.stringify(res, null, 2) };
  }

  if (op === 'read_messages' || op === 'read') {
    const contact = String(args.contact || args.recipient || args.query || '').trim();
    const limit = Math.max(1, Math.min(60, Number(args.limit || 25)));
    const res = runZaloHelper('read_messages', {
      contact,
      limit,
      restore_focus: restoreFocus,
    });
    return { text: JSON.stringify(res, null, 2) };
  }

  if (op === 'send_message' || op === 'send') {
    const recipient = String(args.recipient || args.contact || '').trim();
    const message = String(args.message ?? args.text ?? '').trim();
    if (!recipient) throw new Error('op="send_message" cần truyền "recipient" (tên người nhận).');
    if (!message) throw new Error('op="send_message" cần truyền "message" (nội dung tin nhắn).');
    const res = runZaloHelper('send_message', {
      recipient,
      message,
      restore_focus: restoreFocus,
    });
    return { text: JSON.stringify(res, null, 2) };
  }

  if (op === 'batch_send') {
    const items = Array.isArray(args.items) ? args.items : [];
    if (!items.length) throw new Error('op="batch_send" cần truyền mảng "items": [{recipient, message}].');
    const delayMs = Math.max(400, Math.min(10000, Number(args.delay_ms || 1200)));
    const results = [];
    for (let i = 0; i < Math.min(items.length, 25); i += 1) {
      const it = items[i] || {};
      const r = runZaloHelper('send_message', {
        recipient: String(it.recipient || '').trim(),
        message: String(it.message || '').trim(),
        restore_focus: i === Math.min(items.length, 25) - 1 ? restoreFocus : false,
      });
      results.push({ recipient: it.recipient, ok: Boolean(r?.ok), verified_header: r?.verified_header, error: r?.error });
      if (i < items.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    return { text: JSON.stringify({ ok: true, total: results.length, results }, null, 2) };
  }

  if (op === 'start_call' || op === 'call' || op === 'video_call') {
    const recipient = String(args.recipient || args.contact || '').trim();
    if (!recipient) throw new Error('Gọi Zalo cần truyền "recipient" (tên người nhận).');
    const mode = op === 'video_call' || args.mode === 'video' ? 'video' : 'audio';
    const res = runZaloHelper('start_call', { recipient, mode, restore_focus: false });
    if (res && res.ok && args.opening_speech) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const sp = runZaloHelper('call_control', {
        command: 'speak',
        text: String(args.opening_speech),
        rate: Number(args.rate || 0),
      });
      res.opening_speech = sp;
    }
    return { text: JSON.stringify(res, null, 2) };
  }

  if (op === 'call_control' || op === 'speak_in_call' || op === 'capture_call' || op === 'hangup' || op === 'answer_call') {
    let command = String(args.command || 'status').toLowerCase();
    if (op === 'speak_in_call') command = 'speak';
    if (op === 'capture_call') command = 'capture_frame';
    if (op === 'hangup') command = 'hangup';
    if (op === 'answer_call') command = 'answer';

    const outPath = args.output_path || path.join(os.tmpdir(), `upbrain-zalo-call-${Date.now()}.jpg`);
    const res = runZaloHelper('call_control', {
      command,
      text: String(args.text ?? args.message ?? ''),
      rate: Number(args.rate || 0),
      output_path: outPath,
    });
    if (command === 'capture_frame' && res && res.ok && res.path && fs.existsSync(res.path) && args.return_image !== false) {
      const buf = fs.readFileSync(res.path);
      return {
        text: JSON.stringify(res, null, 2),
        images: [{ mimeType: 'image/jpeg', data: buf.toString('base64') }],
      };
    }
    return { text: JSON.stringify(res, null, 2) };
  }

  throw new Error(
    `op="${op}" không hợp lệ cho upbrain_zalo. Hỗ trợ: status, open, scan_unread, find_contact, read_messages, send_message, batch_send, start_call, call_control, answer_call, speak_in_call, capture_call, hangup.`,
  );
}

const ZALO_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string' } },
  },
  render: (_args, value) => {
    const blocks = [{ type: 'text', text: String(value?.text ?? '') }];
    if (Array.isArray(value?.images)) {
      for (const img of value.images) {
        if (img?.data) blocks.push({ type: 'image', data: img.data, mimeType: img.mimeType || 'image/jpeg' });
      }
    }
    return blocks;
  },
};

export const ZALO_TOOL = {
  name: 'upbrain_zalo',
  description:
    'Trình kết nối Zalo PC đồng bộ trực tiếp (như Gmail / Google Sheets cho AI): tự mở Zalo từ khay hệ thống, quét tin nhắn chưa đọc kèm so sánh tin mới (scan_unread), tìm chính xác người liên hệ (find_contact), đọc lịch sử tin nhắn (read_messages), gửi tin đơn/hàng loạt có chốt chống gửi nhầm (send_message, batch_send), gọi thoại & video call thay chủ nhân (start_call mode=audio|video, answer_call, speak_in_call nói giọng TTS vào cuộc gọi, capture_call chụp khung hình video call cho AI nhìn, hangup cúp máy). Tự trả lại cửa sổ cũ sau khi xong để không đè màn hình.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      op: {
        type: 'string',
        enum: [
          'status',
          'open',
          'scan_unread',
          'find_contact',
          'read_messages',
          'send_message',
          'batch_send',
          'start_call',
          'video_call',
          'call_control',
          'answer_call',
          'speak_in_call',
          'capture_call',
          'hangup',
        ],
        description: 'Thao tác Zalo cần thực hiện (mặc định status).',
      },
      contact: { type: 'string', description: 'Tên liên hệ / nhóm Zalo cần mở hoặc đọc tin nhắn.' },
      recipient: { type: 'string', description: 'Tên người nhận khi gửi tin hoặc gọi điện.' },
      query: { type: 'string', description: 'Từ khóa tìm liên hệ / SĐT.' },
      message: { type: 'string', description: 'Nội dung tin nhắn cần gửi hoặc câu cần nói trong cuộc gọi.' },
      text: { type: 'string', description: 'Bí danh của message cho speak_in_call / call_control.' },
      limit: { type: 'number', description: 'Số tin nhắn gần nhất cần đọc (mặc định 25).' },
      max_threads: { type: 'number', description: 'Số hội thoại cần quét khi scan_unread (mặc định 15).' },
      mode: { type: 'string', enum: ['audio', 'video'], description: 'Chế độ gọi thoại (audio) hoặc gọi video (video) khi start_call.' },
      command: { type: 'string', enum: ['status', 'answer', 'speak', 'capture_frame', 'hangup'], description: 'Lệnh con cho call_control.' },
      opening_speech: { type: 'string', description: 'Câu mở đầu AI tự đọc bằng giọng nói ngay sau khi kết nối cuộc gọi.' },
      rate: { type: 'number', description: 'Tốc độ đọc TTS (-10 đến 10, mặc định 0).' },
      items: {
        type: 'array',
        description: 'Danh sách {recipient, message} cho batch_send.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            recipient: { type: 'string' },
            message: { type: 'string' },
          },
          required: ['recipient', 'message'],
        },
      },
      delay_ms: { type: 'number', description: 'Khoảng nghỉ giữa các tin khi batch_send (mặc định 1200ms).' },
      restore_focus: { type: 'boolean', description: 'Tự trả lại cửa sổ người dùng đang mở sau khi thao tác xong (mặc định true với đọc/quét/gửi).' },
      return_image: { type: 'boolean', description: 'Trả kèm ảnh base64 khi capture_call / capture_frame (mặc định true).' },
    },
  },
  output: ZALO_OUTPUT,
  async execute(args) {
    return executeZalo(args);
  },
};

export default { executeZalo, ZALO_TOOL };
