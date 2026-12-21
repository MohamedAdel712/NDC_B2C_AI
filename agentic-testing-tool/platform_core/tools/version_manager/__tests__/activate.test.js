// Phase 5b — `init/upgrade --from <tgz>` through the real CLI, with real release artifacts built from this
// working tree at chosen versions. Replacing an installation is Windows-only (Phase 4), so the activation
// sequence runs there; the refusals run everywhere.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const { releaseMaker } = require('./realRelease');
const markers = require('../markers');
const state = require('../state');
const { findNpmCli } = require('../extract');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BIN = path.join(REPO, 'bin', 'agentic-testing.js');
const WIN = process.platform === 'win32';
const NPM = findNpmCli();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-act-'));
test.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const release = releaseMaker(work);

const cli = (args) => spawnSync(process.execPath, [BIN, ...args], { cwd: work, encoding: 'utf8', windowsHide: true, timeout: 300000 });
function host(name) {
  const h = path.join(work, name);
  fs.mkdirSync(h);
  fs.writeFileSync(path.join(h, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  return { host: h, tool: path.join(h, 'agentic-testing-tool') };
}
function tree(dir) {
  const out = {};
  const walk = (d, r) => { if (!fs.existsSync(d)) return; for (const n of fs.readdirSync(d).sort()) { const a = path.join(d, n); const rr = r ? `${r}/${n}` : n; const st = fs.lstatSync(a); out[rr] = st.isDirectory() ? 'dir' : sha(fs.readFileSync(a)); if (st.isDirectory()) walk(a, rr); } };
  walk(dir, '');
  return out;
}

let R = null;
const releases = () => R || (R = { a: release('2.1.0'), b: release('2.2.0'), major: release('3.0.0', { upgradeFrom: '>=2.0.0 <4.0.0' }) });

test('install --from, upgrade --from, downgrade --from: markers, store, state and data', { skip: (!WIN && 'replacing an installation is Windows-only') || (!NPM && 'needs npm'), timeout: 900000 }, () => {
  const { a, b } = releases();
  const { host: h, tool } = host('lifecycle');
  let r = cli(['init', '--target', h, '--yes', '--no-mcp', '--git-mode', 'off', '--from', a]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Release 2\.1\.0 verified, stored in agentic-testing-tool\/\.versions\/2\.1\.0\//);
  let act = markers.active(tool);
  assert.deepStrictEqual([act.state, act.version], ['ok', '2.1.0']);
  assert.strictEqual(act.payloadSha256, sha(fs.readFileSync(path.join(tool, '.versions', '2.1.0', 'package', 'PAYLOAD-MANIFEST.json'))));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(tool, '.install_manifest.json'), 'utf8')).version, '2.1.0');

  fs.writeFileSync(path.join(tool, 'platform_core_data', 'knowledge_base', 'PRD.md'), '# our requirements\n');
  const data = tree(path.join(tool, 'platform_core_data'));

  r = cli(['upgrade', '--target', h, '--yes', '--attest-quiescent', '--from', b]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Release 2\.2\.0 verified \(upgrade from 2\.1\.0\)/);
  assert.strictEqual(markers.active(tool).version, '2.2.0');
  assert.deepStrictEqual(tree(path.join(tool, 'platform_core_data')), data, 'platform_core_data/ byte-identical (acceptance 3)');

  r = cli(['upgrade', '--target', h, '--yes', '--attest-quiescent', '--from', a]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /downgrade from 2\.2\.0/);
  assert.strictEqual(markers.active(tool).version, '2.1.0');
  const st = state.read(tool);
  assert.deepStrictEqual(st.history.map((e) => [e.from, e.to]), [[null, '2.1.0'], ['2.1.0', '2.2.0'], ['2.2.0', '2.1.0']]);
  assert.strictEqual(st.previous, '2.2.0');
  assert.ok(st.history.every((e) => /^tx-/.test(e.txid)));
  assert.deepStrictEqual(fs.readdirSync(path.join(tool, '.versions')).sort(), ['.incoming', '2.1.0', '2.2.0', 'manager.json']);

  // §14: the pin followed 2.1.0 → 2.2.0 and stayed at 2.2.0 through the rollback (E1).
  const mgr = require('../manager');
  assert.strictEqual(mgr.readPin(tool).pin.version, '2.2.0');
  const launch = (args) => spawnSync(process.execPath, [path.join(tool, 'agentic-testing.js'), ...args], { cwd: work, encoding: 'utf8', timeout: 300000 });
  let l = launch(['doctor']);
  assert.strictEqual(l.status, 0, l.stdout + l.stderr);
  assert.match(l.stdout, /Installation OK\./, 'the launcher runs the pinned manager against this installation');
  // S5 / M3: pin missing → the launcher stops and writes nothing; the stored manager repairs it.
  fs.rmSync(mgr.pinPath(tool));
  l = launch(['doctor']);
  assert.strictEqual(l.status, 1);
  assert.match(l.stderr, /pin missing/);
  const fix = spawnSync(process.execPath, [path.join(tool, '.versions', '2.2.0', 'package', 'bin', 'agentic-testing.js'), 'doctor', '--repair', '--target', h], { encoding: 'utf8', timeout: 300000 });
  assert.strictEqual(fix.status, 0, fix.stdout + fix.stderr);
  assert.match(fix.stdout, /re-pinned 2\.2\.0/);
  assert.strictEqual(launch(['doctor']).status, 0);
  assert.strictEqual(markers.active(tool).version, '2.1.0', 'manager repair never touches the live application');

  // Acceptance 4: the live tools run from the tool folder and the marker names the active version.
  const mm = spawnSync(process.execPath, [path.join(tool, 'platform_core', 'tools', 'module_manager', 'cli.js'), 'list', '--json'], { cwd: tool, encoding: 'utf8' });
  assert.strictEqual(mm.status, 0, mm.stderr);
  const doc = cli(['doctor', '--target', h]);
  assert.strictEqual(doc.status, 0, doc.stdout + doc.stderr);
  assert.match(doc.stdout, /Installation OK\./);

  // A MAJOR change needs --allow-major; refused without it, nothing changed.
  const before = tree(tool);
  r = cli(['upgrade', '--target', h, '--yes', '--attest-quiescent', '--from', releases().major]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /changes the MAJOR version.*--allow-major/);
  const after = tree(tool);
  assert.deepStrictEqual(after, before, 'nothing changed, the refused release is not kept in the store');
});

test('a dry run with --from changes nothing in the tool folder', { skip: !NPM && 'needs npm', timeout: 600000 }, () => {
  const { a } = releases();
  const { host: h, tool } = host('dry');
  const r = cli(['init', '--target', h, '--dry-run', '--from', a]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /verified in a scratch store/);
  assert.match(r.stdout, /Dry run — nothing was written/);
  assert.ok(!fs.existsSync(tool), 'no tool folder, no store');
});

test('--from refuses a tarball whose release files do not match, before anything is written', { skip: !NPM && 'needs npm', timeout: 600000 }, () => {
  const { a } = releases();
  const bad = path.join(work, 'tampered');
  fs.cpSync(path.dirname(a), bad, { recursive: true });
  const tgz = path.join(bad, path.basename(a));
  const buf = fs.readFileSync(tgz);
  buf[buf.length - 30] ^= 1;
  fs.writeFileSync(tgz, buf);
  const { host: h, tool } = host('tampered-host');
  const r = cli(['init', '--target', h, '--yes', '--from', tgz]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /does not match the published value|CHECKSUM_MISMATCH/);
  assert.ok(!fs.existsSync(tool), 'nothing created: no tool folder, no store');
});

test('inconsistent live markers block --from until doctor --repair', { skip: !NPM && 'needs npm', timeout: 600000 }, () => {
  const { a } = releases();
  const { host: h, tool } = host('markers');
  for (const [d, v] of [['platform_core', '2.1.0'], ['workflows_and_pipelines', '2.0.0']]) {
    fs.mkdirSync(path.join(tool, d), { recursive: true });
    fs.writeFileSync(path.join(tool, d, markers.MARKER), JSON.stringify({ version: v, txid: `tx-${v}` }));
  }
  const r = cli(['init', '--target', h, '--yes', '--attest-quiescent', '--from', a]);
  assert.strictEqual(r.status, 1);
  // Off Windows, replacing an installation is refused first, before anything is read or written.
  assert.match(r.stderr, WIN ? /cannot be determined.*disagree.*doctor --repair/s : /Replacing an installation is refused here.*Nothing was changed/s);
  assert.ok(!fs.existsSync(path.join(tool, '.versions')), 'nothing stored');
});
