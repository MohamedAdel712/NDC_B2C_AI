#!/usr/bin/env node
'use strict';

// headersHelper for the `sheen-knowledge` MCP server (.mcp.json) — mcp/README.md §3.8.1.
//
// Claude Code runs this on every connect and reconnect, and again after a 401/403, and sends the
// JSON object it prints as HTTP headers. It prints {"Authorization":"Bearer <token>"} from the
// user's git-ignored sheen-knowledge.local.json, or {} when there is no usable token — the server
// then refuses the connection and the stage's connection check reports it. It always exits 0 and never
// writes the token anywhere but stdout.

const { readSaved } = require('./store');
const { headersFor } = require('./token');

// --root <dir> points at another platform folder; tests use it. Default: this platform.
const at = process.argv.indexOf('--root');
const root = at !== -1 && process.argv[at + 1] ? process.argv[at + 1] : undefined;

let headers = {};
try {
  headers = headersFor(readSaved(root));
} catch {
  headers = {};
}
if (!headers.Authorization) {
  process.stderr.write('sheen-knowledge: no saved token. Save yours with: node platform_core/tools/mcp/sheen_token/cli.js set\n');
}
process.stdout.write(JSON.stringify(headers));
