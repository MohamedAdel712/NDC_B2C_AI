'use strict';

// Keeps the user's own token in one git-ignored file at the platform root:
//   <platform root>/sheen-knowledge.local.json   (the folder that holds platform_core/)
// It is never written unless git confirms the file is ignored, so a token cannot reach a commit.
// No environment variable, no shell startup file. Nothing here prints the token.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { TOKEN_FILE, tokenFileContent, tokenFromFileContent } = require('./token');

// platform_core/tools/mcp/sheen_token → the platform root, wherever the platform is installed.
const DEFAULT_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

function tokenFile(root = DEFAULT_ROOT) {
  return path.join(root, TOKEN_FILE);
}

function readSaved(root = DEFAULT_ROOT) {
  const file = tokenFile(root);
  if (!fs.existsSync(file)) return null;
  return tokenFromFileContent(fs.readFileSync(file, 'utf8'));
}

// 'ignored' — safe to write · 'not-ignored' — git would track it, never write ·
// 'no-repo' — not inside a git repository (or git is missing), nothing can commit it.
function gitIgnoreStatus(root = DEFAULT_ROOT) {
  const r = spawnSync('git', ['check-ignore', '-q', '--', TOKEN_FILE], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (r.status === 0) return 'ignored';
  if (r.status === 1) return 'not-ignored';
  return 'no-repo';
}

function save(token, root = DEFAULT_ROOT) {
  const file = tokenFile(root);
  fs.writeFileSync(file, tokenFileContent(token), { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* not supported on every file system */ }
  return file;
}

function clear(root = DEFAULT_ROOT) {
  const file = tokenFile(root);
  if (!fs.existsSync(file)) return false;
  fs.unlinkSync(file);
  return true;
}

module.exports = { DEFAULT_ROOT, tokenFile, readSaved, gitIgnoreStatus, save, clear };
