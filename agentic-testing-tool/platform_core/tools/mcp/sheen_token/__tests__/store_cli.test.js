'use strict';

// The token file, the headersHelper and the CLI against throwaway folders. No network: `set` runs
// with --no-check, and `status` is only exercised on paths that stop before the server check.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const store = require('../store');
const { TOKEN_FILE } = require('../token');

const SAMPLE = 'sheen_pat_abcd1234_EFGH5678ijkl9012';
const CLI = path.join(__dirname, '..', 'cli.js');
const HEADERS = path.join(__dirname, '..', 'headers.js');
const HELPER = 'node platform_core/tools/mcp/sheen_token/headers.js';
const hasGit = spawnSync('git', ['--version'], { windowsHide: true }).status === 0;

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sheen-token-'));
}

function gitRepo({ ignore }) {
  const dir = tmp();
  spawnSync('git', ['init', '-q'], { cwd: dir, windowsHide: true });
  if (ignore) fs.writeFileSync(path.join(dir, '.gitignore'), `${TOKEN_FILE}\n`);
  return dir;
}

function writeMcp(dir, entry) {
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: entry ? { 'sheen-knowledge': entry } : {} }));
}

function cli(args, { input, cwd } = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--json'], { input: input || '', cwd, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: r.stdout, json: r.stdout ? JSON.parse(r.stdout) : null };
}

test('store saves, reads back and clears the token file', () => {
  const root = tmp();
  assert.equal(store.readSaved(root), null);
  const file = store.save(SAMPLE, root);
  assert.equal(file, path.join(root, TOKEN_FILE));
  assert.equal(store.readSaved(root), SAMPLE);
  assert.equal(store.clear(root), true);
  assert.equal(store.readSaved(root), null);
  assert.equal(store.clear(root), false);
});

test('gitIgnoreStatus tells ignored, tracked-able and no-repo apart', { skip: !hasGit }, () => {
  assert.equal(store.gitIgnoreStatus(gitRepo({ ignore: true })), 'ignored');
  assert.equal(store.gitIgnoreStatus(gitRepo({ ignore: false })), 'not-ignored');
});

function helper(root) {
  const r = spawnSync(process.execPath, [HEADERS, '--root', root], { encoding: 'utf8', windowsHide: true });
  return { code: r.status, headers: JSON.parse(r.stdout) };
}

test('headers.js prints Authorization from the token file, {} without one, and always exits 0', () => {
  const root = tmp();
  assert.deepEqual(helper(root), { code: 0, headers: {} });
  store.save(SAMPLE, root);
  assert.deepEqual(helper(root), { code: 0, headers: { Authorization: `Bearer ${SAMPLE}` } });
  fs.writeFileSync(path.join(root, TOKEN_FILE), '{ broken');
  assert.deepEqual(helper(root), { code: 0, headers: {} });
});

test('set refuses to write when git would track the token file', { skip: !hasGit }, () => {
  const root = gitRepo({ ignore: false });
  writeMcp(root, { type: 'http', url: 'https://example.test/mcp', headersHelper: HELPER });
  const r = cli(['set', '--no-check', '--project', root, '--root', root], { input: SAMPLE });
  assert.equal(r.code, 7);
  assert.equal(r.json.saved, false);
  assert.ok(!fs.existsSync(path.join(root, TOKEN_FILE)));
  assert.ok(!r.out.includes(SAMPLE), 'the token is never printed');
});

test('set saves into the ignored file, and status/clear follow', { skip: !hasGit }, () => {
  const root = gitRepo({ ignore: true });
  writeMcp(root, { type: 'http', url: 'https://example.test/mcp', headersHelper: HELPER });
  const r = cli(['set', '--no-check', '--project', root, '--root', root], { input: `Bearer <${SAMPLE}>\n` });
  assert.equal(r.code, 0);
  assert.equal(r.json.saved, true);
  assert.equal(r.json.gitIgnore, 'ignored');
  assert.equal(r.json.reconnectNeeded, true);
  assert.ok(!r.out.includes(SAMPLE), 'the token is never printed');
  assert.equal(store.readSaved(root), SAMPLE, 'the pasted value was cleaned before saving');

  const c = cli(['clear', '--root', root]);
  assert.equal(c.code, 0);
  assert.equal(c.json.cleared, true);
  const s = cli(['status', '--project', root, '--root', root]);
  assert.equal(s.code, 3, 'no token after clear');
});

test('set rejects a malformed token and a token given as an argument', () => {
  const root = tmp();
  writeMcp(root, { type: 'http', url: 'https://example.test/mcp', headersHelper: HELPER });
  assert.equal(cli(['set', '--no-check', '--project', root, '--root', root], { input: 'short' }).code, 2);
  assert.equal(cli(['set', SAMPLE, '--project', root, '--root', root]).code, 2);
  assert.ok(!fs.existsSync(path.join(root, TOKEN_FILE)));
});

test('exit 6 when the server is missing, or registered without the headersHelper', () => {
  const root = tmp();
  writeMcp(root, null);
  assert.equal(cli(['status', '--project', root, '--root', root]).code, 6);
  writeMcp(root, { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ${SHEEN_KNOWLEDGE_TOKEN}' } });
  const r = cli(['set', '--no-check', '--project', root, '--root', root], { input: SAMPLE });
  assert.equal(r.code, 6);
  assert.equal(r.json.headersHelper, false);
  assert.ok(!fs.existsSync(path.join(root, TOKEN_FILE)));
});

test('status reports exit 7 for a saved token file that git would track', { skip: !hasGit }, () => {
  const root = gitRepo({ ignore: false });
  writeMcp(root, { type: 'http', url: 'https://example.test/mcp', headersHelper: HELPER });
  store.save(SAMPLE, root);
  const r = cli(['status', '--project', root, '--root', root]);
  assert.equal(r.code, 7);
  assert.ok(!r.out.includes(SAMPLE));
});
