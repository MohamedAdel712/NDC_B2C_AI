'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TOKEN_FILE, normalizeToken, validateToken, describeToken, tokenFileContent, tokenFromFileContent,
  headersFor, serverEntryFromMcpJson, usesHeadersHelper,
} = require('../token');

const SAMPLE = 'sheen_pat_abcd1234_EFGH5678ijkl9012';

test('normalizeToken undoes the usual paste mistakes', () => {
  assert.equal(normalizeToken(`  ${SAMPLE}\n`).token, SAMPLE);
  assert.equal(normalizeToken(`<${SAMPLE}>`).token, SAMPLE);
  assert.equal(normalizeToken(`"${SAMPLE}"`).token, SAMPLE);
  assert.equal(normalizeToken(`Bearer ${SAMPLE}`).token, SAMPLE);
  assert.equal(normalizeToken(`Bearer <${SAMPLE}>`).token, SAMPLE);
  assert.equal(normalizeToken(`"Bearer <${SAMPLE}>"`).token, SAMPLE);
  assert.deepEqual(normalizeToken(SAMPLE).fixes, []);
  assert.ok(normalizeToken(`<${SAMPLE}>`).fixes.some((f) => f.includes('<>')));
});

test('validateToken accepts a plain token and rejects malformed ones', () => {
  assert.deepEqual(validateToken(SAMPLE), []);
  assert.ok(validateToken('').length);
  assert.ok(validateToken('short').length);
  assert.ok(validateToken(`${SAMPLE} extra`).length, 'spaces');
  assert.ok(validateToken(`${SAMPLE}'`).length, 'a quote is never part of a token');
  assert.ok(validateToken(`${SAMPLE}\r\nX-Injected: 1`).length, 'no header injection');
  assert.ok(validateToken('a'.repeat(8193)).length, 'absurdly long');
});

test('describeToken never reveals the value', () => {
  const d = describeToken(SAMPLE);
  assert.ok(!d.includes(SAMPLE.slice(0, 6)));
  assert.match(d, /set \(\d+ characters\)/);
  assert.equal(describeToken(''), 'not set');
});

test('the token file round-trips, and broken content reads as no token', () => {
  assert.equal(TOKEN_FILE, 'sheen-knowledge.local.json');
  const content = tokenFileContent(SAMPLE, new Date('2026-12-10T00:00:00Z'));
  assert.equal(tokenFromFileContent(content), SAMPLE);
  assert.match(content, /"savedAt": "2026-12-10T00:00:00.000Z"/);
  assert.equal(tokenFromFileContent(''), null);
  assert.equal(tokenFromFileContent('{ broken'), null);
  assert.equal(tokenFromFileContent('{"token": ""}'), null);
  assert.equal(tokenFromFileContent('{"token": 42}'), null);
});

test('headersFor sends Authorization only for a well-formed token', () => {
  assert.deepEqual(headersFor(SAMPLE), { Authorization: `Bearer ${SAMPLE}` });
  assert.deepEqual(headersFor(null), {});
  assert.deepEqual(headersFor('short'), {});
  assert.deepEqual(headersFor(`${SAMPLE}\nX: 1`), {});
});

test('serverEntryFromMcpJson finds the entry, and tolerates a missing one or broken JSON', () => {
  const mcp = JSON.stringify({ mcpServers: { 'sheen-knowledge': { type: 'http', url: 'https://example.test/mcp' } } });
  assert.equal(serverEntryFromMcpJson(mcp).url, 'https://example.test/mcp');
  assert.equal(serverEntryFromMcpJson(JSON.stringify({ mcpServers: {} })), null);
  assert.equal(serverEntryFromMcpJson('{ broken'), null);
});

test('usesHeadersHelper recognises the helper at any install path', () => {
  assert.ok(usesHeadersHelper({ headersHelper: 'node platform_core/tools/mcp/sheen_token/headers.js' }));
  assert.ok(usesHeadersHelper({ headersHelper: 'node "my tool/platform_core/tools/mcp/sheen_token/headers.js"' }));
  assert.ok(!usesHeadersHelper({ headers: { Authorization: 'Bearer ${SHEEN_KNOWLEDGE_TOKEN}' } }));
  assert.ok(!usesHeadersHelper(null));
});
