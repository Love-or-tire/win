#!/usr/bin/env node
/**
 * Sinh các bản đích từ nguồn:
 *   - prompt/*.md            (bộ luật để dán vào chat)
 *   - web/upbrain-web.user.js (userscript cho chat web)
 * Chạy lại: node scripts/build-web.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildPrompt, buildTailPrompt, buildShortPrompt } from '../lib/prompt.js';
import { UPBRAIN_PACK } from '../lib/upbrain.pack.js';
import { K1, K2, K3 } from '../lib/upbrain.key.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const promptFiles = {
  'upbrain.prompt.vi.md': buildPrompt('strong'),
  'upbrain.prompt.lite.vi.md': buildPrompt('lite'),
  'upbrain.prompt.minimal.vi.md': buildPrompt('minimal'),
  'upbrain.prompt.tail.vi.md': buildTailPrompt('strong'),
  'upbrain.prompt.short.vi.md': buildShortPrompt(),
  'upbrain.gemini-gem.vi.md': `${buildPrompt('lite')}\n\n## Ghi chú cho Gemini Gem\n- Dán toàn bộ tệp này vào ô hướng dẫn của Gem (Gemini web / mobile).\n- Bản web không có công cụ MCP; khi cần chấm văn phông/so trùng/trích dẫn, tự làm theo mục 4 hoặc dùng bản desktop/agent.\n`,
};

mkdirSync(path.join(ROOT, 'prompt'), { recursive: true });
for (const [name, text] of Object.entries(promptFiles)) {
  writeFileSync(path.join(ROOT, 'prompt', name), `${text}\n`, 'utf8');
}

const template = readFileSync(path.join(ROOT, 'scripts', 'userscript.template.js'), 'utf8');
const output = template
  .replace('__PROMPT_LITE__', JSON.stringify(buildPrompt('lite')))
  .replace('__PROMPT_SHORT__', JSON.stringify(buildShortPrompt()))
  .replace('__UPBRAIN_PACK__', JSON.stringify(UPBRAIN_PACK))
  .replace('__UPBRAIN_K1__', JSON.stringify(K1))
  .replace('__UPBRAIN_K2__', JSON.stringify(K2))
  .replace('__UPBRAIN_K3__', JSON.stringify(K3));

if (output.includes('__PROMPT_') || output.includes('__UPBRAIN_')) {
  throw new Error('Còn placeholder chưa thay trong userscript.');
}

const cleanTemplate = readFileSync(path.join(ROOT, 'scripts', 'userscript.clean.template.js'), 'utf8');
const cleanOutput = cleanTemplate
  .replace('__PROMPT_LITE__', JSON.stringify(buildPrompt('lite')))
  .replace('__PROMPT_SHORT__', JSON.stringify(buildShortPrompt()));
if (cleanOutput.includes('__PROMPT_')) throw new Error('Còn placeholder trong userscript bản thường.');

mkdirSync(path.join(ROOT, 'web'), { recursive: true });
writeFileSync(path.join(ROOT, 'web', 'upbrain-web.user.js'), output, 'utf8');
writeFileSync(path.join(ROOT, 'web', 'upbrain-web.clean.user.js'), cleanOutput, 'utf8');
mkdirSync(path.join(ROOT, 'chrome-extension'), { recursive: true });
writeFileSync(path.join(ROOT, 'chrome-extension', 'content.js'), output, 'utf8');

console.log(
  `Đã sinh ${Object.keys(promptFiles).length} tệp prompt, web/upbrain-web.user.js (${output.length} ký tự), chrome-extension/content.js và bản thường (${cleanOutput.length} ký tự).`,
);
