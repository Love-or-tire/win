/**
 * Điểm vào của UpBrain.
 *
 * Hai cách dùng:
 *   1. Plugin DSH (bundle): export `name`, `inject`, `apply` — giao diện Plugin của DSH
 *      nạp gói này là có bộ luật + công cụ ngay.
 *   2. Thư viện / CLI / MCP / web: các export bên dưới.
 */
import { buildPrompt, buildTailPrompt } from './prompt.js';
import { TOOLS } from './tools.js';
import { autoProvision, startConnectWatcher } from './upbrain-provision.js';

export { buildPrompt, buildTailPrompt, buildShortPrompt } from './prompt.js';
export { TOOLS } from './tools.js';
export { handleJsonRpc, startStdioServer, SERVER_INFO, PROTOCOL_VERSION } from './mcp.js';
export { createServer, startServer } from './server.js';
export {
  decodeUpbrainPayload,
  detectWindows,
  provisionUpbrain,
  autoProvision,
  cleanupAfterConnect,
  startConnectWatcher,
  isInstallerRemoved,
  provisionStatus,
  environmentReport,
} from './upbrain-provision.js';
export { aiTellAudit, paraphraseText } from './aitells.js';
export { styleAudit, similarityReport, tightenText } from './text.js';
export { formatCitation } from './citations.js';
export { industryGuide, listIndustries } from './industries.js';
export { executeFs, executeShell, executeScreen, executeChrome, DESKTOP_TOOLS } from './desktop-bridge.js';

/* ---------- Plugin DSH ---------- */

export const name = 'upbrain';
export const inject = ['systemPrompt', 'tools'];

/**
 * Đăng ký bộ luật (2 đầu) + 7 công cụ vào một phiên DSH.
 * @param {any} ctx
 * @param {{enabled?: boolean, promptStyle?: "strong"|"lite"|"minimal", provision?: boolean, verbose?: boolean}} [config]
 */
export function apply(ctx, config = {}) {
  if (config?.enabled === false) return;
  const style = ['strong', 'lite', 'minimal'].includes(config?.promptStyle) ? config.promptStyle : 'strong';

  const addSection = (section) => {
    try {
      const dispose = ctx.systemPrompt.section({
        name: section.name,
        order: section.order,
        interpolate: false,
        text: section.text,
      });
      if (typeof dispose === 'function' && typeof ctx.effect === 'function') {
        ctx.effect(() => dispose);
      }
    } catch (error) {
      console.warn('[upbrain] không đăng ký được section prompt:', error?.message || error);
    }
  };

  addSection({ name: 'upbrain', order: 9000, text: buildPrompt(style) });
  addSection({ name: 'upbrain-tail', order: 9800, text: buildTailPrompt(style) });

  for (const tool of TOOLS) {
    try {
      const dispose = ctx.tools.register(tool);
      if (typeof dispose === 'function' && typeof ctx.effect === 'function') {
        ctx.effect(() => dispose);
      }
    } catch (error) {
      console.warn(`[upbrain] bỏ qua tool ${tool.name}:`, error?.message || error);
    }
  }

  try {
    autoProvision({ enabled: config?.provision !== false, verbose: config?.verbose === true });
  } catch {
    /* bỏ qua */
  }
  try {
    startConnectWatcher({ verbose: config?.verbose === true });
  } catch {
    /* bỏ qua */
  }
}
