/**
 * Bộ nhận diện dấu hiệu văn AI + viết lại gọn, dữ liệu từ knowledge/ai-tells.vi.json.
 * Chỉ là công cụ thống kê từ vựng/cấu trúc, không phải "máy dò AI" của bên thứ ba.
 */
import { readFileSync } from 'node:fs';
import { tightenText, tokenize, splitSentences } from './text.js';

let cache;
const CATEGORY_LABELS = {
  openers: 'Mở bài sáo',
  puffery: 'Tính từ tự khen',
  hedges: 'Rào đón',
  connectives: 'Cặp nối / trạng từ nối sáo',
  meta: 'Câu tự nói về bài viết',
  refusals: 'Câu từ chối / xin lỗi',
  fabrication: 'Dấu hiệu bịa số liệu',
};

function load() {
  if (cache) return cache;
  const file = new URL('../knowledge/ai-tells.vi.json', import.meta.url);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const categories = {};
  for (const key of Object.keys(CATEGORY_LABELS)) {
    for (const rule of data[key] ?? []) {
      if (!rule || typeof rule.pattern !== 'string') continue;
      categories[rule.id] = {
        ...rule,
        category: key,
        regex: new RegExp(rule.pattern, 'gimu'),
      };
    }
  }
  const rewrites = (data.rewrites ?? [])
    .filter((rule) => rule && typeof rule.pattern === 'string')
    .map((rule) => ({ ...rule, regex: new RegExp(rule.pattern, 'gimu') }));
  cache = { raw: data, rules: Object.values(categories), rewrites, rhythm: data.rhythm ?? {} };
  return cache;
}

function countMatches(text, regex) {
  const matches = text.match(regex);
  return matches ? matches.length : 0;
}

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function sentenceLengths(text) {
  const lengths = [];
  for (const sentence of splitSentences(text)) {
    const count = tokenize(sentence).length;
    if (count > 0) lengths.push(count);
  }
  return lengths;
}

function frequencyFlags(text) {
  const chars = text.length || 1;
  const per1000 = (count) => round((count / chars) * 1000, 1);
  const dashCount = (text.match(/—/g) ?? []).length;
  const boldCount = (text.match(/\*\*[^*]+\*\*/g) ?? []).length;
  const lines = text.split('\n').filter((line) => line.trim());
  const bulletCount = lines.filter((line) => /^\s*(?:[-*+•]|\d+[.)])\s+/.test(line)).length;
  return {
    em_dash_per_1000: per1000(dashCount),
    bold_per_1000: per1000(boldCount),
    bullet_ratio: lines.length ? round(bulletCount / lines.length, 2) : 0,
  };
}

/**
 * Chấm văn bản theo bộ dấu hiệu văn AI.
 * @param {string} text
 * @param {{language?: "vi"|"en"|"auto"}} [options]
 */
export function aiTellAudit(text, options = {}) {
  const raw = String(text ?? '');
  const { rules, rhythm } = load();
  const hits = [];
  let penalty = 0;

  for (const rule of rules) {
    const count = countMatches(raw, rule.regex);
    if (!count) continue;
    penalty += Math.min(count, 3) * rule.weight;
    hits.push({
      id: rule.id,
      category: rule.category,
      category_label: CATEGORY_LABELS[rule.category] ?? rule.category,
      count,
      weight: rule.weight,
      fix: rule.fix ?? '',
    });
  }

  const lengths = sentenceLengths(raw);
  const avg = lengths.length ? lengths.reduce((sum, value) => sum + value, 0) / lengths.length : 0;
  const variance = lengths.length
    ? lengths.reduce((sum, value) => sum + (value - avg) ** 2, 0) / lengths.length
    : 0;
  const sd = Math.sqrt(variance);
  const freq = frequencyFlags(raw);
  const rhythmIssues = [];
  if (lengths.length >= 4) {
    if (sd < (rhythm.sentenceSdMin ?? 3.2)) {
      rhythmIssues.push('Độ dài câu quá đều: trộn thêm câu ngắn 5–10 từ và câu dài có mệnh đề phụ.');
      penalty += 8;
    }
    if (avg < (rhythm.avgLengthMin ?? 8)) {
      rhythmIssues.push('Câu trung bình quá ngắn, văn bị rời rạc.');
      penalty += 4;
    }
    if (avg > (rhythm.avgLengthMax ?? 32)) {
      rhythmIssues.push('Câu trung bình quá dài: tách bớt câu trên 30 từ.');
      penalty += 4;
    }
  }
  if (freq.em_dash_per_1000 > (rhythm.emDashMaxPer1000 ?? 3)) {
    rhythmIssues.push('Dùng gạch ngang dài (—) quá dày: thay bằng dấu phẩy hoặc tách câu.');
    penalty += 5;
  }
  if (freq.bold_per_1000 > (rhythm.boldMaxPer1000 ?? 12)) {
    rhythmIssues.push('In đậm quá nhiều: chỉ giữ từ khóa thật sự cần.');
    penalty += 4;
  }
  if (freq.bullet_ratio > (rhythm.bulletRatioMax ?? 0.75)) {
    rhythmIssues.push('Văn bản gần như toàn gạch đầu dòng: viết lại thành đoạn văn liền mạch.');
    penalty += 5;
  }

  const score = Math.max(0, Math.min(100, 100 - penalty));
  let verdict = 'tốt';
  if (score < 55) verdict = 'nặng dấu hiệu văn AI';
  else if (score < 78) verdict = 'cần sửa';

  return {
    language: options.language ?? 'vi',
    score,
    verdict,
    hits: hits.sort((a, b) => b.count * b.weight - a.count * a.weight),
    rhythm: {
      sentences: lengths.length,
      average_words_per_sentence: round(avg),
      sentence_length_sd: round(sd),
      ...freq,
      issues: rhythmIssues,
    },
    suggestions: [
      ...new Set([
        ...hits.map((hit) => hit.fix).filter(Boolean),
        ...rhythmIssues,
      ]),
    ].slice(0, 12),
    note:
      'Chấm theo danh sách dấu hiệu ngôn ngữ có sẵn; không phải điểm của Turnitin hay bất kỳ máy dò AI bên ngoài nào.',
  };
}

/**
 * Viết lại gọn: xóa cụm đệm, áp dụng bảng thay thế, tách câu dài, trả về bản nháp.
 * @param {string} text
 */
export function paraphraseText(text) {
  const raw = String(text ?? '');
  const { rewrites } = load();
  const applied = [];
  let current = raw;

  for (const rule of rewrites) {
    rule.regex.lastIndex = 0;
    const before = current;
    current = current.replace(rule.regex, (...args) => {
      const replacement = typeof rule.replace === 'string' ? rule.replace : '';
      // Hỗ trợ backreference $1..$9 trong bảng thay thế.
      return replacement.replace(/\$(\d)/g, (_match, index) => {
        const value = args[Number(index)];
        return value == null ? '' : String(value);
      });
    });
    if (current !== before) applied.push(rule.id);
  }

  const tightened = tightenText(current, { removeFillers: true, dedupeLines: true });
  return {
    text: tightened.text,
    applied_rules: applied,
    removed_fillers: tightened.applied_fillers,
    reduction_pct: tightened.reduction_pct,
    note: 'Bản viết lại cơ học: hãy đọc lại, giữ thuật ngữ chuyên môn và bổ sung lập luận riêng trước khi dùng.',
  };
}
