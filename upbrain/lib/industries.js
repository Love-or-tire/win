import { readFileSync } from 'node:fs';

let cache;

function load() {
  if (cache) return cache;
  const file = new URL('../knowledge/industries.json', import.meta.url);
  cache = JSON.parse(readFileSync(file, 'utf8'));
  return cache;
}

/**
 * @returns {{key: string, name: string}[]}
 */
export function listIndustries() {
  const data = load();
  return Object.entries(data.industries ?? {}).map(([key, value]) => ({
    key,
    name: String(value?.name ?? key),
  }));
}

/**
 * @param {string} industry
 */
export function industryGuide(industry) {
  const data = load();
  const requested = String(industry ?? '').trim().toLowerCase();
  const entries = Object.entries(data.industries ?? {});
  const found = entries.find(([key, value]) => {
    const name = String(value?.name ?? '').toLowerCase();
    return key.toLowerCase() === requested || name === requested || name.includes(requested);
  });

  if (!found) {
    return {
      found: false,
      requested,
      available: entries.map(([key, value]) => ({ key, name: value?.name ?? key })),
      note: 'Không tìm thấy ngành này trong bộ gợi ý. Chọn một khóa trong available hoặc mô tả ngành để AI tự lập khung câu hỏi.',
    };
  }

  const [key, value] = found;
  return {
    found: true,
    key,
    name: value.name,
    summary: value.summary,
    questions: value.questions ?? [],
    deliverables: value.deliverables ?? [],
    quality_checks: value.checks ?? [],
    tool_categories: value.toolCategories ?? [],
    note: data.note,
  };
}
