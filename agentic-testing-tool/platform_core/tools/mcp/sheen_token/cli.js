#!/usr/bin/env node
'use strict';

// Sheen Knowledge token CLI — mcp/README.md §3.8.1.
//
// .mcp.json registers `sheen-knowledge` with a headersHelper (headers.js) that reads each user's own
// token from the git-ignored sheen-knowledge.local.json at the platform root. This CLI checks a token
// against the server and saves it there — only after git confirms the file is ignored. It never
// prints a token.
//
// Usage:
//   node platform_core/tools/mcp/sheen_token/cli.js status [--json]
//   node platform_core/tools/mcp/sheen_token/cli.js set [--json] [--no-check]      (asks, input hidden)
//   <token on stdin> | node platform_core/tools/mcp/sheen_token/cli.js set [--json] [--no-check]
//   node platform_core/tools/mcp/sheen_token/cli.js clear [--json]
//   any command: [--project <dir>]  folder holding .mcp.json (default: nearest one above the cwd)
//                [--root <dir>]     folder holding platform_core/ (default: this platform)
//
// The token is never taken from an argument, so it stays out of process listings and shell history.
// In a terminal, `set` asks for it with hidden input (nothing echoed); otherwise it reads stdin.
//
// Exit codes:
//   0  status: a token is saved and the server accepts it · set: saved · clear: done
//   2  usage error, or the supplied token is malformed (nothing saved)
//   3  status: no token is saved for this user
//   4  the server rejected the token (nothing saved)
//   5  the server could not be reached (nothing saved unless --no-check)
//   6  sheen-knowledge is not registered in .mcp.json, or not with the headersHelper
//   7  git would track the token file — it is not ignored (nothing saved)

const fs = require('fs');
const path = require('path');
const {
  SERVER_NAME, TOKEN_FILE, normalizeToken, validateToken, describeToken, serverEntryFromMcpJson, usesHeadersHelper,
} = require('./token');
const store = require('./store');
const { checkToken } = require('./check');
const { promptHidden } = require('./prompt');

const RECONNECT = 'Claude Code reads it on the next connection — no restart needed. If sheen-knowledge shows as failed, run /mcp, select sheen-knowledge, and Reconnect.';

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if ((key === 'project' || key === 'root') && next !== undefined) { out[key] = next; i += 1; } else out[key] = true;
  }
  return out;
}

function findMcpJson(start) {
  let dir = path.resolve(start);
  for (;;) {
    const file = path.join(dir, '.mcp.json');
    if (fs.existsSync(file)) return file;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function registration(args) {
  const file = args.project ? path.join(path.resolve(args.project), '.mcp.json') : findMcpJson(process.cwd());
  if (!file || !fs.existsSync(file)) return { file, entry: null };
  return { file, entry: serverEntryFromMcpJson(fs.readFileSync(file, 'utf8')) };
}

function rootOf(args) {
  return args.root ? path.resolve(args.root) : store.DEFAULT_ROOT;
}

// In a terminal: a hidden prompt. Piped: the whole of stdin.
function readToken() {
  if (process.stdin.isTTY) {
    if (typeof process.stdin.setRawMode !== 'function') return Promise.resolve('');
    return promptHidden('Sheen Knowledge token (input hidden, paste then press Enter): ');
  }
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

function finish(args, code, report, lines) {
  if (args.json) console.log(JSON.stringify({ exitCode: code, ...report }, null, 2));
  else for (const l of lines) console.log(l);
  process.exitCode = code;
}

// Exit 6 unless .mcp.json registers the server with this tool's headersHelper; returns the entry.
function requireRegistration(args) {
  const { file, entry } = registration(args);
  if (!entry) {
    finish(args, 6, { registered: false, mcpJson: file },
      [`${SERVER_NAME} is not registered in ${file || 'any .mcp.json above this folder'}.`,
        'Re-run the platform installer, or see docs/integrations/SHEEN_KNOWLEDGE_MCP.md §4.']);
    return null;
  }
  if (!usesHeadersHelper(entry)) {
    finish(args, 6, { registered: true, headersHelper: false, mcpJson: file },
      [`${SERVER_NAME} in ${file} does not use the headersHelper, so a saved token would not be sent.`,
        'Set its "headersHelper" to `node <platform folder>/platform_core/tools/mcp/sheen_token/headers.js` (docs/integrations/SHEEN_KNOWLEDGE_MCP.md §4).']);
    return null;
  }
  return entry;
}

function notIgnoredLines(file) {
  return [`${file} is not ignored by git, so a token there could be committed.`,
    `Add \`${TOKEN_FILE}\` to the .gitignore next to it, then try again.`];
}

async function status(args) {
  const entry = requireRegistration(args);
  if (!entry) return undefined;
  const root = rootOf(args);
  const file = store.tokenFile(root);
  const token = store.readSaved(root) || '';
  const ignore = fs.existsSync(file) ? store.gitIgnoreStatus(root) : null;
  const report = { registered: true, headersHelper: true, tokenFile: file, saved: describeToken(token), gitIgnore: ignore };
  const lines = [`Token file: ${file} — ${report.saved}`];

  if (ignore === 'not-ignored') return finish(args, 7, { ...report, check: 'skipped' }, [...lines, ...notIgnoredLines(file)]);
  if (!token) {
    lines.push('No token. Ask the user for their own Sheen Knowledge token, then save it with `set`.');
    return finish(args, 3, { ...report, check: 'skipped' }, lines);
  }
  const { result, status: http } = await checkToken(entry.url, token);
  report.check = result;
  report.httpStatus = http;
  lines.push(`Server check: ${result}${http ? ` (HTTP ${http})` : ''}`);
  const code = result === 'accepted' ? 0 : result === 'rejected' ? 4 : 5;
  if (code === 4) lines.push('The token was rejected. Ask the user for a valid token (expired or revoked tokens are rejected).');
  return finish(args, code, report, lines);
}

async function set(args) {
  const entry = requireRegistration(args);
  if (!entry) return undefined;
  const root = rootOf(args);
  const file = store.tokenFile(root);
  let raw;
  try {
    raw = await readToken();
  } catch (err) {
    if (err.code !== 'CANCELLED') throw err;
    return finish(args, 2, { saved: false, error: 'cancelled' }, ['Cancelled. Nothing saved.']);
  }
  const { token, fixes } = normalizeToken(raw);
  const errors = validateToken(token);
  if (errors.length) {
    return finish(args, 2, { saved: false, errors, fixes },
      [`Not saved: ${errors.join('; ')}.`, 'Run `node platform_core/tools/mcp/sheen_token/cli.js set` in a terminal and paste the token when asked.']);
  }
  const lines = fixes.length ? [`Cleaned the pasted value: ${fixes.join(', ')}.`] : [];

  const ignore = store.gitIgnoreStatus(root);
  if (ignore === 'not-ignored') {
    return finish(args, 7, { saved: false, gitIgnore: ignore, tokenFile: file, fixes }, [...lines, 'Not saved.', ...notIgnoredLines(file)]);
  }

  let check = 'skipped';
  if (!args['no-check']) {
    const r = await checkToken(entry.url, token);
    check = r.result;
    if (r.result === 'rejected') {
      return finish(args, 4, { saved: false, check, httpStatus: r.status, fixes },
        [...lines, `Not saved: the server rejected this token (HTTP ${r.status}). Ask the user for a valid token.`]);
    }
    if (r.result === 'unreachable') {
      return finish(args, 5, { saved: false, check, httpStatus: r.status, fixes },
        [...lines, `Not saved: the server could not be reached (${r.status ? `HTTP ${r.status}` : r.error}). Retry, or re-run with --no-check.`]);
    }
    lines.push(`Server check: accepted (HTTP ${r.status}).`);
  }
  store.save(token, root);
  lines.push(`Saved for this user only in ${file}${ignore === 'ignored' ? ' (git-ignored)' : ' (not in a git repository)'}.`, RECONNECT);
  return finish(args, 0, { saved: true, tokenFile: file, gitIgnore: ignore, check, fixes, reconnectNeeded: true }, lines);
}

function clear(args) {
  const root = rootOf(args);
  const removed = store.clear(root);
  return finish(args, 0, { cleared: removed, tokenFile: store.tokenFile(root) },
    [removed ? `Removed ${store.tokenFile(root)}. The next connection sends no token.` : 'No saved token to remove.']);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (args._.length > 1) {
    return finish(args, 2, { error: 'unexpected argument' },
      ['Unexpected argument. Never put the token on the command line: run `set` and paste it when asked.']);
  }
  if (cmd === 'status') return status(args);
  if (cmd === 'set') return set(args);
  if (cmd === 'clear') return clear(args);
  return finish(args, 2, { error: 'usage' },
    ['Usage: cli.js status | set | clear  [--json] [--project <dir>] [--root <dir>] (set asks for the token, or reads it from stdin)']);
}

main().catch((err) => {
  console.error(`sheen_token: ${err.message}`);
  process.exitCode = 1;
});
