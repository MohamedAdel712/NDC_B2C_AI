'use strict';

// Pure helpers for the Sheen Knowledge token (mcp/README.md §3.8.1). No I/O here: store.js persists,
// check.js calls the server, headers.js serves the token to Claude Code, cli.js wires them.
// A token value is never logged or returned in output.

const SERVER_NAME = 'sheen-knowledge';

// The git-ignored file that holds a user's own token, at the platform root (the folder holding
// platform_core/). The installer and the platform's own .gitignore both ignore it.
const TOKEN_FILE = 'sheen-knowledge.local.json';

// Characters a bearer token can carry in an HTTP header without quoting.
const TOKEN_PATTERN = /^[A-Za-z0-9._~+/=-]+$/;
const MIN_LENGTH = 16;
const MAX_LENGTH = 8192;

// Undo the common paste mistakes: surrounding whitespace, quotes, <angle brackets>, a "Bearer " prefix.
function normalizeToken(raw) {
  const fixes = [];
  let t = String(raw == null ? '' : raw).trim();
  for (let changed = true; changed;) {
    changed = false;
    if (/^bearer\s+/i.test(t)) { t = t.replace(/^bearer\s+/i, '').trim(); fixes.push('removed "Bearer " prefix'); changed = true; }
    const pairs = [['<', '>'], ['"', '"'], ["'", "'"], ['`', '`']];
    for (const [open, close] of pairs) {
      if (t.length >= 2 && t.startsWith(open) && t.endsWith(close)) {
        t = t.slice(1, -1).trim();
        fixes.push(`removed surrounding ${open}${close}`);
        changed = true;
      }
    }
  }
  return { token: t, fixes };
}

function validateToken(token) {
  const errors = [];
  if (!token) errors.push('the token is empty');
  else {
    if (token.length < MIN_LENGTH) errors.push(`the token is shorter than ${MIN_LENGTH} characters`);
    if (token.length > MAX_LENGTH) errors.push(`the token is longer than ${MAX_LENGTH} characters`);
    if (!TOKEN_PATTERN.test(token)) errors.push('the token contains spaces or characters a token never has');
  }
  return errors;
}

// A description that says nothing about the value itself.
function describeToken(token) {
  return token ? `set (${token.length} characters)` : 'not set';
}

// The token file's content. savedAt helps a user tell an old token from a new one.
function tokenFileContent(token, now = new Date()) {
  return `${JSON.stringify({ token, savedAt: now.toISOString() }, null, 2)}\n`;
}

// The token from the file's content, or null when the content is missing, broken or has no token.
function tokenFromFileContent(text) {
  try {
    const parsed = JSON.parse(String(text || ''));
    return parsed && typeof parsed.token === 'string' && parsed.token ? parsed.token : null;
  } catch {
    return null;
  }
}

// The headers the headersHelper prints: Authorization for a well-formed token, otherwise none.
function headersFor(token) {
  return token && validateToken(token).length === 0 ? { Authorization: `Bearer ${token}` } : {};
}

// The server entry in a project's .mcp.json, or null. The URL lives there, never in this tool.
function serverEntryFromMcpJson(text) {
  try {
    const parsed = JSON.parse(text);
    const entry = parsed && parsed.mcpServers && parsed.mcpServers[SERVER_NAME];
    return entry && typeof entry.url === 'string' ? entry : null;
  } catch {
    return null;
  }
}

// True when the entry reads the token through this tool's headersHelper.
function usesHeadersHelper(entry) {
  return Boolean(entry && typeof entry.headersHelper === 'string' && /sheen_token[\\/]headers\.js/.test(entry.headersHelper));
}

module.exports = {
  SERVER_NAME,
  TOKEN_FILE,
  normalizeToken,
  validateToken,
  describeToken,
  tokenFileContent,
  tokenFromFileContent,
  headersFor,
  serverEntryFromMcpJson,
  usesHeadersHelper,
};
