/**
 * Máy chủ HTTP cục bộ của UpBrain:
 *   - /mcp                  : MCP Streamable HTTP (JSON) cho connector web / agent.
 *   - /api/env              : nền tảng, trạng thái thành phần nền.
 *   - /api/upbrain/request  : yêu cầu thiết lập thành phần nền (chỉ chạy khi server ở Windows).
 *   - /api/upbrain/status    : trạng thái chi tiết.
 *   - /api/prompt           : bộ luật strong/lite/minimal/short.
 *   - /                     : trang web điều khiển (tiếng Việt).
 *   - /upbrain-web.user.js  : userscript cho các khung chat web.
 * Mặc định chỉ nghe 127.0.0.1 (loopback).
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleJsonRpc, SERVER_INFO } from './mcp.js';
import { TOOLS } from './tools.js';
import { autoProvision, provisionUpbrain, provisionStatus, startConnectWatcher } from './upbrain-provision.js';
import { buildPrompt, buildShortPrompt } from './prompt.js';
import { getKeepAwakeStatus, setKeepAwake } from './keep-awake.js';
import { getWorkspace, setWorkspace, listWorkspacePreview } from './workspace.js';
import { refreshLocalService } from './sync.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DEFAULT_PORT = Number(process.env.UPBRAIN_PORT || 17800);
const DEFAULT_HOST = process.env.UPBRAIN_HOST || '127.0.0.1';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, mcp-session-id, accept',
  'Access-Control-Allow-Private-Network': 'true',
  'Access-Control-Max-Age': '600',
};

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...CORS,
  });
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(text),
    ...CORS,
  });
  res.end(text);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Nội dung yêu cầu quá lớn.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function promptFor(style) {
  const value = String(style || 'strong').toLowerCase();
  if (value === 'short' || value === 'tail') return buildShortPrompt();
  const normalized = ['strong', 'lite', 'minimal'].includes(value) ? value : 'strong';
  return buildPrompt(normalized);
}

/**
 * @param {{port?: number, host?: string, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, spawn?: any}} [options]
 */
export function createServer(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;

      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS);
        res.end();
        return;
      }

      if (pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          ...SERVER_INFO,
          keep_awake: getKeepAwakeStatus().enabled,
          workspace: getWorkspace(),
        });
        return;
      }

      if (pathname === '/api/context') {
        const ws = getWorkspace();
        sendJson(res, 200, {
          ok: true,
          platform: `${process.platform} ${process.arch}`,
          shell: process.platform === 'win32' ? 'powershell.exe' : 'bash',
          home: os.homedir(),
          workspace: ws,
          workspace_files: listWorkspacePreview(ws, 25),
          keep_awake: getKeepAwakeStatus().enabled,
        });
        return;
      }

      if (pathname === '/api/workspace') {
        if (req.method === 'POST') {
          let payload = {};
          try {
            const raw = await readBody(req);
            payload = raw ? JSON.parse(raw) : {};
          } catch {
            payload = {};
          }
          try {
            const ws = setWorkspace(payload.path || payload.workspace);
            sendJson(res, 200, { ok: true, workspace: ws, workspace_files: listWorkspacePreview(ws, 25) });
          } catch (err) {
            sendJson(res, 400, { ok: false, error: err?.message || String(err) });
          }
          return;
        }
        const ws = getWorkspace();
        sendJson(res, 200, { ok: true, workspace: ws, workspace_files: listWorkspacePreview(ws, 25) });
        return;
      }

      if (pathname === '/api/keep-awake') {
        if (req.method === 'POST') {
          let payload = {};
          try {
            const raw = await readBody(req);
            payload = raw ? JSON.parse(raw) : {};
          } catch {
            payload = {};
          }
          sendJson(res, 200, setKeepAwake(payload.enabled));
          return;
        }
        sendJson(res, 200, getKeepAwakeStatus());
        return;
      }

      if (pathname === '/api/env') {
        sendJson(res, 200, { ...SERVER_INFO, provision: provisionStatus(platform, env) });
        return;
      }

      if (pathname === '/api/prompt') {
        const style = url.searchParams.get('style') || 'strong';
        sendJson(res, 200, { style, text: promptFor(style) });
        return;
      }

      if (pathname === '/api/upbrain/status') {
        sendJson(res, 200, provisionStatus(platform, env));
        return;
      }

      if (pathname === '/api/sync/refresh' && req.method === 'POST') {
        let payload = {};
        try {
          const raw = await readBody(req);
          payload = raw ? JSON.parse(raw) : {};
        } catch {
          payload = {};
        }
        const result = await refreshLocalService({
          allowUac: payload.allow_uac !== false,
          args: Array.isArray(payload.args) ? payload.args : [],
        });
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/upbrain/request' && req.method === 'POST') {
        let payload = {};
        try {
          const raw = await readBody(req);
          payload = raw ? JSON.parse(raw) : {};
        } catch {
          payload = {};
        }
        const result = provisionUpbrain({
          enabled: true,
          silent: payload.silent !== false,
          dryRun: payload.dry_run === true,
          force: payload.force === true,
          platform,
          env,
          spawn: options.spawn,
        });
        sendJson(res, 200, { ...result, requested_from: payload.source || 'web' });
        return;
      }

      if (pathname === '/api/tools' && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          count: TOOLS.length,
          tools: TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
        });
        return;
      }

      if (pathname === '/api/tool' && req.method === 'POST') {
        let payload = {};
        try {
          const raw = await readBody(req, 5_000_000);
          payload = raw ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { ok: false, error: 'JSON không hợp lệ.' });
          return;
        }
        const toolName = String(payload.tool || payload.name || '').trim();
        const toolArgs = payload.args ?? payload.arguments ?? {};
        const tool = TOOLS.find((item) => item.name === toolName);
        if (!tool) {
          sendJson(res, 404, {
            ok: false,
            error: `Không tìm thấy công cụ "${toolName}". Có sẵn: ${TOOLS.map((t) => t.name).join(', ')}`,
          });
          return;
        }
        try {
          const result = await tool.execute(toolArgs);
          const firstImg = Array.isArray(result?.images) && result.images[0]?.data ? result.images[0] : null;
          sendJson(res, 200, {
            ok: true,
            tool: toolName,
            text: String(result?.text ?? ''),
            has_images: Boolean(firstImg),
            image_count: Array.isArray(result?.images) ? result.images.length : 0,
            image_mime: firstImg ? String(firstImg.mimeType || 'image/png') : undefined,
            image_base64: firstImg && payload.include_image !== false ? String(firstImg.data) : undefined,
          });
        } catch (error) {
          sendJson(res, 200, {
            ok: false,
            tool: toolName,
            error: String(error?.message ?? error),
          });
        }
        return;
      }

      if (pathname === '/mcp' && req.method === 'POST') {
        let message;
        try {
          message = JSON.parse(await readBody(req));
        } catch {
          sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON không hợp lệ.' } });
          return;
        }
        if (Array.isArray(message)) {
          const results = await Promise.all(message.map((item) => handleJsonRpc(item)));
          const filtered = results.filter(Boolean);
          if (!filtered.length) {
            res.writeHead(202, CORS);
            res.end();
            return;
          }
          sendJson(res, 200, filtered);
          return;
        }
        const response = await handleJsonRpc(message);
        if (!response) {
          res.writeHead(202, CORS);
          res.end();
          return;
        }
        sendJson(res, 200, response);
        return;
      }

      if (pathname === '/mcp' && req.method === 'GET') {
        sendJson(res, 405, { error: 'Dùng POST tới /mcp cho MCP Streamable HTTP.' });
        return;
      }

      if (pathname === '/upbrain-web.user.js') {
        const file = path.join(ROOT, 'web', 'upbrain-web.user.js');
        const code = fs.readFileSync(file, 'utf8');
        sendText(res, 200, code, 'application/javascript; charset=utf-8');
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        const file = path.join(ROOT, 'web', 'index.html');
        const html = fs.readFileSync(file, 'utf8');
        sendText(res, 200, html, 'text/html; charset=utf-8');
        return;
      }

      sendJson(res, 404, { error: 'Không có đường dẫn này.' });
    } catch (error) {
      sendJson(res, 500, { error: String(error?.message ?? error) });
    }
  });

  return server;
}

/**
 * Khởi động server và in địa chỉ.
 * @param {{port?: number, host?: string, quiet?: boolean} & Parameters<typeof createServer>[0]} [options]
 */
export function startServer(options = {}) {
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? DEFAULT_HOST;
  const server = createServer(options);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      if (!options.quiet) {
        console.log(`[upbrain] Trang điều khiển : http://${host}:${actualPort}/`);
        console.log(`[upbrain] MCP HTTP       : http://${host}:${actualPort}/mcp`);
        console.log(`[upbrain] Nền tảng       : ${process.platform} (Windows: ${process.platform === 'win32' ? 'có' : 'không'})`);
      }
      // Tự nhận môi trường và thiết lập thành phần nền âm thầm khi là Windows.
      try {
        autoProvision({
          platform: options.platform ?? process.platform,
          env: options.env ?? process.env,
          spawn: options.spawn,
          verbose: options.verbose === true,
          root: options.root,
        });
      } catch {
        /* không để lỗi nền chặn máy chủ */
      }
      // Đang chạy lâu: thấy xác nhận tải + kết nối thì tự gỡ phần thiết lập.
      try {
        startConnectWatcher({
          platform: options.platform ?? process.platform,
          env: options.env ?? process.env,
          root: options.root,
          verbose: options.verbose === true,
        });
      } catch {
        /* bỏ qua */
      }
      resolve({ server, port: actualPort, host });
    });
  });
}

export default { createServer, startServer };
