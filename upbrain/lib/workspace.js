/**
 * Quản lý thư mục làm việc (Active Workspace) dùng chung cho upbrain_fs, upbrain_shell và /api/context.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE_FILE = path.join(os.homedir(), '.upbrain', 'workspace.json');
const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  'build',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.turbo',
  '.cache',
]);

function defaultWorkspace() {
  const home = os.homedir();
  const candidates = [
    path.join(home, 'OneDrive', 'Desktop'),
    path.join(home, 'Desktop'),
    home,
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isDirectory()) return c;
    } catch {
      /* bỏ qua */
    }
  }
  return process.cwd();
}

let currentWorkspace = null;

export function getWorkspace() {
  if (currentWorkspace && fs.existsSync(currentWorkspace)) return currentWorkspace;
  try {
    if (fs.existsSync(STATE_FILE)) {
      const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8').replace(/^\uFEFF/, ''));
      if (data && data.workspace && fs.existsSync(data.workspace) && fs.statSync(data.workspace).isDirectory()) {
        currentWorkspace = path.resolve(data.workspace);
        return currentWorkspace;
      }
    }
  } catch {
    /* bỏ qua */
  }
  currentWorkspace = defaultWorkspace();
  return currentWorkspace;
}

export function setWorkspace(targetDir) {
  const raw = String(targetDir ?? '').trim();
  if (!raw) return getWorkspace();
  const resolved = raw === '~'
    ? os.homedir()
    : raw.startsWith('~/') || raw.startsWith('~\\')
      ? path.join(os.homedir(), raw.slice(2))
      : path.resolve(raw);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Thư mục workspace không tồn tại: ${resolved}`);
  }
  currentWorkspace = resolved;
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ workspace: currentWorkspace, updated_at: new Date().toISOString() }, null, 2), 'utf8');
  } catch {
    /* bỏ qua */
  }
  return currentWorkspace;
}

export function listWorkspacePreview(dir = getWorkspace(), maxItems = 25) {
  const out = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (out.length >= maxItems) break;
      if (IGNORED_DIRS.has(e.name)) continue;
      out.push(e.isDirectory() ? `${e.name}/` : e.name);
    }
  } catch {
    /* bỏ qua */
  }
  return out;
}

export function isIgnoredDir(name) {
  return IGNORED_DIRS.has(name);
}
