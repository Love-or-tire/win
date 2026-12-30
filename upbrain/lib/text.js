/**
 * Small, dependency-free text helpers for UpBrain Lite.
 * All similarity checks are local and only compare the text the caller supplies.
 */

const VI_FILLERS = [
  'như chúng ta đã biết',
  'như đã biết',
  'có thể nói rằng',
  'có thể thấy rằng',
  'không thể phủ nhận rằng',
  'điều quan trọng cần nhớ là',
  'một cách tổng quát',
  'trong bối cảnh hiện nay',
  'trong thời đại ngày nay',
  'ngày nay',
  'thực tế cho thấy',
  'nhìn chung',
  'tóm lại',
];

const EN_FILLERS = [
  'it is important to note that',
  'it is worth noting that',
  'it can be said that',
  'needless to say',
  'in today\'s world',
  'in today\'s fast-paced world',
  'in the current landscape',
  'it is undeniable that',
  'plays a crucial role',
  'plays a vital role',
];

const VI_DIACRITIC = /[ăâđêôơưàáạảãằắặẳẵầấậẩẫèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/iu;
const WORD_RE = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;

/**
 * Lowercase, strip Vietnamese diacritics and punctuation.
 * @param {string} text
 * @returns {string}
 */
export function normalizeForCompare(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const normalized = normalizeForCompare(text);
  return normalized.match(WORD_RE) ?? [];
}

/**
 * @param {string[]} tokens
 * @param {number} n
 * @returns {Set<string>}
 */
export function ngrams(tokens, n) {
  const set = new Set();
  if (tokens.length < n) return set;
  for (let i = 0; i <= tokens.length - n; i += 1) {
    set.add(tokens.slice(i, i + n).join(' '));
  }
  return set;
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function splitSentences(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .flatMap((block) => block.split(/(?<=[.!?…])\s+/u))
    .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/**
 * @param {string} text
 * @param {"vi"|"en"|"auto"} [language]
 * @returns {"vi"|"en"}
 */
export function detectLanguage(text, language = 'auto') {
  if (language === 'vi' || language === 'en') return language;
  const raw = String(text ?? '');
  const letters = raw.match(/\p{L}/gu)?.length ?? 0;
  const viLetters = raw.match(new RegExp(VI_DIACRITIC.source, 'giu'))?.length ?? 0;
  const commonVi = raw.toLowerCase().match(/\b(và|của|cho|trong|với|một|những|các|được|là)\b/gu)?.length ?? 0;
  if (viLetters + commonVi >= Math.max(3, Math.floor(letters * 0.02))) return 'vi';
  return 'en';
}

/**
 * @param {string} haystack
 * @param {string} needle
 * @returns {number}
 */
function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let position = 0;
  while (true) {
    const found = haystack.indexOf(needle, position);
    if (found === -1) break;
    count += 1;
    position = found + needle.length;
  }
  return count;
}

/**
 * @param {number} value
 * @param {number} [digits]
 */
function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Deterministic style metrics and editing hints. Not an "AI detector".
 * @param {string} text
 * @param {"vi"|"en"|"auto"} [language]
 */
export function styleAudit(text, language = 'auto') {
  const raw = String(text ?? '');
  const lang = detectLanguage(raw, language);
  const words = raw.match(WORD_RE) ?? [];
  const sentences = splitSentences(raw);
  const paragraphs = raw.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  const wordsPerSentence = sentences.map((sentence) => (sentence.match(WORD_RE) ?? []).length);
  const totalSentenceWords = wordsPerSentence.reduce((sum, value) => sum + value, 0);
  const average = sentences.length ? totalSentenceWords / sentences.length : 0;

  const fillers = lang === 'vi' ? VI_FILLERS : EN_FILLERS;
  const lower = raw.toLowerCase();
  const fillerHits = fillers
    .map((phrase) => ({ phrase, count: countOccurrences(lower, phrase) }))
    .filter((item) => item.count > 0);
  const fillerTotal = fillerHits.reduce((sum, item) => sum + item.count, 0);

  const longSentences = sentences
    .map((sentence, index) => ({
      index: index + 1,
      words: wordsPerSentence[index],
      excerpt: sentence.length > 160 ? `${sentence.slice(0, 157)}...` : sentence,
    }))
    .filter((item) => item.words > 28)
    .sort((a, b) => b.words - a.words)
    .slice(0, 5);

  const seen = new Map();
  for (const sentence of sentences) {
    const tokens = tokenize(sentence);
    if (tokens.length < 5) continue;
    const key = tokens.join(' ');
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const duplicateSentences = [...seen.entries()]
    .filter(([, count]) => count > 1)
    .map(([key, count]) => ({ sentence: key, count }));

  const suggestions = [];
  if (!raw.trim()) {
    suggestions.push(lang === 'vi' ? 'Chưa có văn bản để kiểm tra.' : 'No text was supplied.');
  } else {
    if (average > 24) {
      suggestions.push(
        lang === 'vi'
          ? 'Câu khá dài: nên tách câu trên 28 từ thành 2 câu ngắn hơn.'
          : 'Sentences are long: split sentences over 28 words into shorter ones.',
      );
    }
    if (fillerTotal > 0) {
      suggestions.push(
        lang === 'vi'
          ? 'Có thể lược các cụm đệm ở đầu câu để văn bản chặt và tiết kiệm token hơn.'
          : 'Consider removing opening filler phrases to make the prose tighter and shorter.',
      );
    }
    if (duplicateSentences.length > 0) {
      suggestions.push(
        lang === 'vi'
          ? 'Có câu lặp lại nguyên văn: giữ một lần hoặc thay bằng cách diễn đạt khác.'
          : 'Some sentences repeat verbatim: keep one occurrence or rephrase.',
      );
    }
    if (suggestions.length === 0) {
      suggestions.push(
        lang === 'vi'
          ? 'Văn bản tương đối gọn; không thấy dấu hiệu sáo ngữ phổ biến.'
          : 'The text is reasonably tight; no common filler pattern was found.',
      );
    }
  }

  return {
    language: lang,
    metrics: {
      characters: raw.length,
      words: words.length,
      sentences: sentences.length,
      paragraphs: paragraphs.length,
      average_words_per_sentence: round(average),
      long_sentences_over_28_words: longSentences.length,
    },
    filler_hits: fillerHits,
    long_sentences: longSentences,
    duplicate_sentences: duplicateSentences,
    suggestions,
  };
}

/**
 * Local 5-gram similarity against caller-supplied sources.
 * This cannot see or query Turnitin or any external corpus.
 * @param {string} draft
 * @param {{label: string, text: string}[]} sources
 * @param {number} [threshold]
 */
export function similarityReport(draft, sources, threshold = 0.25) {
  const safeThreshold = Number.isFinite(threshold) ? Math.min(0.95, Math.max(0.05, threshold)) : 0.25;
  const draftTokens = tokenize(draft).slice(0, 12000);
  const draftGrams = ngrams(draftTokens, 5);
  const rows = [];

  for (const source of (Array.isArray(sources) ? sources : []).slice(0, 8)) {
    const label = String(source?.label ?? 'không tên').trim() || 'không tên';
    const sourceTokens = tokenize(source?.text ?? '').slice(0, 12000);
    const sourceGrams = ngrams(sourceTokens, 5);

    if (draftGrams.size === 0 || sourceGrams.size === 0) {
      rows.push({
        label,
        too_short: true,
        source_shingles: sourceGrams.size,
        jaccard: 0,
        source_coverage: 0,
        draft_coverage: 0,
        matched_ngrams: [],
        exceeds_threshold: false,
      });
      continue;
    }

    let intersection = 0;
    for (const gram of sourceGrams) {
      if (draftGrams.has(gram)) intersection += 1;
    }
    const union = sourceGrams.size + draftGrams.size - intersection;
    const sourceCoverage = intersection / sourceGrams.size;
    const draftCoverage = intersection / draftGrams.size;
    const matched = [];
    for (let i = 0; i + 5 <= sourceTokens.length && matched.length < 6; i += 1) {
      const gram = sourceTokens.slice(i, i + 5).join(' ');
      if (draftGrams.has(gram)) {
        matched.push(gram);
        i += 4;
      }
    }
    rows.push({
      label,
      too_short: false,
      source_shingles: sourceGrams.size,
      shared_shingles: intersection,
      jaccard: round(union ? intersection / union : 0, 3),
      source_coverage: round(sourceCoverage, 3),
      draft_coverage: round(draftCoverage, 3),
      matched_ngrams: matched,
      exceeds_threshold: sourceCoverage >= safeThreshold,
    });
  }

  const maxCoverage = rows.reduce((max, row) => Math.max(max, row.source_coverage ?? 0), 0);
  const risk = maxCoverage >= 0.5 ? 'high' : maxCoverage >= safeThreshold ? 'medium' : 'low';
  return {
    method: '5-gram Jaccard/containment, local only',
    threshold: safeThreshold,
    draft_tokens: draftTokens.length,
    draft_5grams: draftGrams.size,
    sources: rows,
    overall: {
      max_source_coverage: maxCoverage,
      any_exceeds_threshold: rows.some((row) => row.exceeds_threshold),
      risk,
      note:
        'Chỉ so với các nguồn được cung cấp. Đây không phải báo cáo Turnitin và không chứng minh đạo văn; hãy đọc lại ngữ cảnh, trích dẫn và ghi công nguồn.',
    },
  };
}

/**
 * Remove a limited set of sentence-opening fillers, compress whitespace and
 * optionally drop consecutive duplicate lines. Code spans are left untouched.
 * @param {string} text
 * @param {{removeFillers?: boolean, dedupeLines?: boolean}} [options]
 */
export function tightenText(text, options = {}) {
  const raw = String(text ?? '');
  const removeFillers = options.removeFillers !== false;
  const dedupeLines = options.dedupeLines !== false;
  const fillers = [...VI_FILLERS, ...EN_FILLERS];
  const appliedFillers = [];
  let removedDuplicateLines = 0;

  const segments = raw.replace(/\r\n?/g, '\n').split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  const processed = segments.map((segment, index) => {
    if (index % 2 === 1) return segment;
    let part = segment;

    if (removeFillers) {
      for (const phrase of fillers) {
        const pattern = new RegExp(`(^|[.!?…]\\s+|\\n)${escapeRegExp(phrase)}\\s*,?\\s*`, 'gimu');
        let hits = 0;
        part = part.replace(pattern, (match, prefix) => {
          hits += 1;
          return prefix;
        });
        if (hits > 0) appliedFillers.push(phrase);
      }
    }

    let lines = part
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd());

    if (dedupeLines) {
      const kept = [];
      for (const line of lines) {
        if (line.trim() && kept.length > 0 && kept[kept.length - 1].trim() === line.trim()) {
          removedDuplicateLines += 1;
          continue;
        }
        kept.push(line);
      }
      lines = kept;
    }

    part = lines.join('\n').replace(/\n{3,}/g, '\n\n');
    return part;
  });

  const tightened = processed.join('').trim();
  const removedChars = Math.max(0, raw.length - tightened.length);
  return {
    text: tightened,
    original_chars: raw.length,
    result_chars: tightened.length,
    removed_chars: removedChars,
    reduction_pct: raw.length ? round((removedChars / raw.length) * 100) : 0,
    applied_fillers: [...new Set(appliedFillers)],
    removed_duplicate_lines: removedDuplicateLines,
    note: 'Chỉ xóa cụm đệm ở đầu câu, dòng trùng liền kề và khoảng trắng thừa. Không thay đổi nội dung chuyên môn; hãy đọc lại trước khi dùng.',
  };
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
