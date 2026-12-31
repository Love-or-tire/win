/**
 * Lõi MCP (Model Context Protocol) không phụ thuộc gói ngoài.
 * Dùng chung cho stdio (agent desktop/CLI) và HTTP (connector trên web).
 */
import readline from 'node:readline';
import { TOOLS } from './tools.js';

export const SERVER_INFO = { name: 'upbrain', version: '2.6.0' };
export const PROTOCOL_VERSION = '2024-11-05';

function ok(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function fail(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * Xử lý một bản tin JSON-RPC. Trả về null với notification (không có id).
 * @param {any} message
 */
export async function handleJsonRpc(message) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
    return fail(message?.id ?? null, -32600, 'Bản tin JSON-RPC không hợp lệ.');
  }
  const { id, method, params } = message;
  const isNotification = id === undefined || id === null;

  try {
    switch (method) {
      case 'initialize':
        return isNotification
          ? null
          : ok(id, {
              protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
              capabilities: { tools: { listChanged: false } },
              serverInfo: SERVER_INFO,
            });
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;
      case 'ping':
        return isNotification ? null : ok(id, {});
      case 'tools/list':
        return isNotification
          ? null
          : ok(id, {
              tools: TOOLS.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.parameters,
              })),
            });
      case 'tools/call': {
        const name = params?.name;
        const args = params?.arguments ?? {};
        const tool = TOOLS.find((item) => item.name === name);
        if (!tool) return isNotification ? null : fail(id, -32602, `Không có công cụ: ${name}`);
        try {
          const value = await tool.execute(args);
          const content = [{ type: 'text', text: String(value?.text ?? '') }];
          if (Array.isArray(value?.images)) {
            for (const img of value.images) {
              if (img?.data) {
                content.push({
                  type: 'image',
                  data: String(img.data),
                  mimeType: String(img.mimeType || 'image/png'),
                });
              }
            }
          }
          return isNotification
            ? null
            : ok(id, {
                content,
                isError: false,
              });
        } catch (error) {
          return isNotification
            ? null
            : ok(id, {
                content: [{ type: 'text', text: `Lỗi công cụ ${name}: ${error?.message ?? error}` }],
                isError: true,
              });
        }
      }
      case 'resources/list':
        return isNotification ? null : ok(id, { resources: [] });
      case 'prompts/list':
        return isNotification ? null : ok(id, { prompts: [] });
      default:
        return isNotification ? null : fail(id, -32601, `Phương thức không hỗ trợ: ${method}`);
    }
  } catch (error) {
    return isNotification ? null : fail(id, -32603, String(error?.message ?? error));
  }
}

/**
 * Chạy MCP qua stdio (mỗi dòng một bản tin JSON).
 */
export function startStdioServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify(fail(null, -32700, 'Không phân tích được JSON.'))}\n`);
      return;
    }
    handleJsonRpc(message).then((response) => {
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    });
  });
  rl.on('close', () => {
    process.exitCode = 0;
  });
}
