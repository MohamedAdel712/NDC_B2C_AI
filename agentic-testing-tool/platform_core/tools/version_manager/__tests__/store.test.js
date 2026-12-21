// Phase 5a — version store, live markers, compatibility.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const store = require('../store');
const markers = require('../markers');
const { check } = require('../compatibility');
const { findNpmCli } = require('../extract');
const { makeRelease } = require('./releaseFixture');

const skip = !findNpmCli() && 'npm not found beside Node';

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const tool = path.join(root, 'agentic-testing-tool');
  fs.mkdirSync(tool);
  return { root, tool };
}

test('add verifies the three release files, stores the package, records .verified; re-adding keeps it', { skip }, (t) => {
  const s = sandbox(t);
  const r = makeRelease(path.join(s.root, 'dl'), '2.1.0');
  const a = store.add(s.tool, r.tarball, { now: new Date('2026-12-02T00:00:00Z') });
  assert.deepStrictEqual([a.version, a.added], ['2.1.0', true]);
  assert.ok(fs.existsSync(path.join(a.dir, 'package', 'bin', 'agentic-testing.js')));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(a.dir, 'release.json'), 'utf8')).version, '2.1.0');
  assert.strictEqual(store.verify(s.tool, '2.1.0').ok, true);
  assert.strictEqual(store.add(s.tool, r.tarball).added, false, 'an existing verified version is kept');
  assert.deepStrictEqual(store.list(s.tool).map((x) => [x.version, x.channel]), [['2.1.0', 'stable']]);
});

test('add refuses a different build of a version already stored (STORE_CONFLICT) and keeps the stored one', { skip }, (t) => {
  const s = sandbox(t);
  store.add(s.tool, makeRelease(path.join(s.root, 'dl'), '2.1.0').tarball);
  const before = fs.readFileSync(path.join(s.tool, '.versions', '2.1.0', 'release.json'));
  const other = makeRelease(path.join(s.root, 'dl2'), '2.1.0', { files: { 'extra.txt': 'another build\n' } });
  assert.throws(() => store.add(s.tool, other.tarball), (e) => e.code === 'STORE_CONFLICT' && /different build/.test(e.message));
  assert.deepStrictEqual(fs.readFileSync(path.join(s.tool, '.versions', '2.1.0', 'release.json')), before);
  assert.strictEqual(store.verify(s.tool, '2.1.0').ok, true);
});

test('markers: the payload hash is taken only from a package in a version store, never from a clone root', (t) => {
  const s = sandbox(t);
  const clone = path.join(s.root, 'clone');
  const pkg = path.join(s.tool, '.versions', '2.1.0', 'package');
  for (const d of [clone, pkg]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'PAYLOAD-MANIFEST.json'), '{}\n'); }
  assert.strictEqual(markers.payloadSha256Of(clone), null, 'a stale manifest in a clone is ignored');
  assert.match(markers.payloadSha256Of(pkg), /^[0-9a-f]{64}$/);
  assert.deepStrictEqual(JSON.parse(markers.markerText({ version: '2.1.0' })), { version: '2.1.0', txid: null });
});

test('legacy adoption (§6.4): snapshot without rebuilt files, verified, matched on the next call; a stored release matches', (t) => {
  const legacy = require('../legacy');
  const s = sandbox(t);
  const host = s.root;
  const w = (rel, c) => { const p = path.join(s.tool, ...rel.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };
  w('platform_core/tools/x.js', 'x\n');
  w('platform_core/knowledge/patterns/repair_patterns/REPAIR-900.md', 'promoted\n');
  w('platform_core/knowledge/PROMOTION_LEDGER.json', JSON.stringify({ entries: [{ id: 'p1', status: 'applied', target: 'patterns/repair_patterns/REPAIR-900.md' }] }));
  w('platform_core/knowledge/PROMOTION_LEDGER.json.lock', 'fence\n');
  w('platform_core/knowledge/.promotions/p1/body.md', 'b\n');
  w('workflows_and_pipelines/pipeline/pipeline.md', 'p\n');
  w('.install_manifest.json', JSON.stringify({ version: '2.0.0' }));
  fs.mkdirSync(path.join(host, '.claude', 'skills', 'explorer-skill'), { recursive: true });
  fs.writeFileSync(path.join(host, '.claude', 'skills', 'explorer-skill', 'SKILL.md'), 'skill\n');
  const now = new Date('2026-11-23T10:00:00Z');
  const a = legacy.adopt({ toolRoot: s.tool, targetRoot: host, onDisk: { configVersion: 1, 'modules.json': 2 }, now });
  assert.deepStrictEqual(a, { version: 'legacy-20261123', created: true });
  const v = store.verify(s.tool, 'legacy-20261123');
  assert.strictEqual(v.ok, true, v.problems.join('; '));
  assert.deepStrictEqual(v.manifest.files.map((f) => f.path), ['.claude/skills/explorer-skill/SKILL.md', 'platform_core/tools/x.js', 'workflows_and_pipelines/pipeline/pipeline.md']);
  assert.deepStrictEqual([v.manifest.version, v.manifest.contracts], ['2.0.0', { configVersion: 1, dataSchemas: { 'modules.json': 2 } }]);
  assert.deepStrictEqual(legacy.adopt({ toolRoot: s.tool, targetRoot: host, now }), { version: 'legacy-20261123', created: false }, 'the same live code is matched, not snapshot twice');
  assert.deepStrictEqual(store.list(s.tool).map((x) => x.version), ['legacy-20261123']);
  w('platform_core/tools/x.js', 'changed\n');
  assert.deepStrictEqual(legacy.adopt({ toolRoot: s.tool, targetRoot: host, now }), { version: 'legacy-20261123-2', created: true });
  // Installed from a clone: markers name a version but no payload — not a release, so it is adopted too
  // (here it matches the snapshot just taken, markers excluded).
  for (const d of markers.LIVE) fs.writeFileSync(path.join(s.tool, d, markers.MARKER), markers.markerText({ version: '2.0.0' }));
  assert.deepStrictEqual(legacy.adopt({ toolRoot: s.tool, targetRoot: host, now }), { version: 'legacy-20261123-2', created: false });
  for (const d of markers.LIVE) fs.writeFileSync(path.join(s.tool, d, markers.MARKER), markers.markerText({ version: '2.1.0', payloadSha256: 'a'.repeat(64) }));
  assert.strictEqual(legacy.adopt({ toolRoot: s.tool, targetRoot: host, now }), null, 'a release installation is never adopted');
});

test('add refuses before extraction: missing release.json/SHA256SUMS, release.json not matching its sum, wrong file', { skip }, (t) => {
  const s = sandbox(t);
  const r = makeRelease(path.join(s.root, 'dl'), '2.1.0');
  const lone = path.join(s.root, 'lone');
  fs.mkdirSync(lone);
  fs.copyFileSync(r.tarball, path.join(lone, path.basename(r.tarball)));
  assert.throws(() => store.add(s.tool, path.join(lone, path.basename(r.tarball))), (e) => e.code === 'RELEASE_FILES_MISSING');
  fs.appendFileSync(path.join(r.dir, 'release.json'), ' ');
  assert.throws(() => store.add(s.tool, r.tarball), (e) => e.code === 'CHECKSUM_MISMATCH' && /release\.json/.test(e.message));
  const r2 = makeRelease(path.join(s.root, 'dl2'), '2.1.1');
  fs.copyFileSync(r2.tarball, path.join(r2.dir, 'other.tgz'));
  assert.throws(() => store.add(s.tool, path.join(r2.dir, 'other.tgz')), (e) => e.code === 'CHECKSUM_MISMATCH' && /does not list other\.tgz/.test(e.message));
  assert.ok(!fs.existsSync(path.join(s.tool, '.versions', '2.1.0')) && !fs.existsSync(path.join(s.tool, '.versions', '2.1.1')));
});

test('verify detects a hand-edited stored file, an extra file and an edited manifest; a damaged version is never overwritten', { skip }, (t) => {
  const s = sandbox(t);
  const r = makeRelease(path.join(s.root, 'dl'), '2.1.0');
  const { dir } = store.add(s.tool, r.tarball);
  const x = path.join(dir, 'package', 'platform_core', 'tools', 'x.js');
  // Stored files are read-only (W2a); a deliberate edit clears the attribute first, as a person would.
  fs.chmodSync(x, 0o644);
  fs.appendFileSync(x, '// edit');
  let v = store.verify(s.tool, '2.1.0');
  assert.strictEqual(v.ok, false);
  assert.match(v.problems.join(), /changed: platform_core\/tools\/x\.js/);
  assert.throws(() => store.add(s.tool, r.tarball), (e) => e.code === 'STORE_DAMAGED');
  fs.writeFileSync(x, 'module.exports = "2.1.0";\n');
  assert.strictEqual(store.verify(s.tool, '2.1.0').ok, true);
  fs.writeFileSync(path.join(dir, 'package', 'extra.js'), 'x');
  assert.match(store.verify(s.tool, '2.1.0').problems.join(), /not in the manifest: extra\.js/);
  fs.rmSync(path.join(dir, 'package', 'extra.js'));
  const mf = path.join(dir, 'package', 'PAYLOAD-MANIFEST.json');
  fs.chmodSync(mf, 0o644); // read-only (W2a): a deliberate edit clears it first
  fs.writeFileSync(mf, fs.readFileSync(mf, 'utf8').replace('"2.1.0"', '"2.1.0" '));
  v = store.verify(s.tool, '2.1.0');
  assert.match(v.problems.join(), /changed since it was verified/);
  assert.match(store.verify(s.tool, '9.9.9').problems.join(), /not in the store/);
});

test('list orders newest first; remove never touches a protected version and disappears in one rename', { skip }, (t) => {
  const s = sandbox(t);
  for (const v of ['2.1.0', '2.2.0-rc.1', '2.10.0']) store.add(s.tool, makeRelease(path.join(s.root, `dl-${v}`), v).tarball);
  fs.mkdirSync(path.join(s.tool, '.versions', 'legacy-20261201'));
  assert.deepStrictEqual(store.list(s.tool).map((x) => x.version), ['2.10.0', '2.2.0-rc.1', '2.1.0', 'legacy-20261201']);
  assert.throws(() => store.remove(s.tool, '2.1.0', { protect: ['2.1.0', '2.10.0'] }), (e) => e.code === 'PROTECTED');
  assert.throws(() => store.remove(s.tool, '../x'), (e) => e.code === 'INVALID_ARGUMENT');
  store.remove(s.tool, '2.2.0-rc.1', { protect: ['2.1.0'] });
  assert.deepStrictEqual(store.list(s.tool).map((x) => x.version), ['2.10.0', '2.1.0', 'legacy-20261201']);
  assert.deepStrictEqual(fs.readdirSync(path.join(s.tool, '.versions', '.incoming')), []);
});

test('markers: none, consistent, and inconsistent (missing, differing, invalid) — inconsistent blocks', (t) => {
  const s = sandbox(t);
  for (const d of markers.LIVE) fs.mkdirSync(path.join(s.tool, d));
  assert.strictEqual(markers.active(s.tool).state, 'none');
  assert.strictEqual(markers.requireConsistent(s.tool), null);
  const put = (d, m) => fs.writeFileSync(path.join(s.tool, d, markers.MARKER), typeof m === 'string' ? m : JSON.stringify(m));
  put('platform_core', { version: '2.1.0', txid: 'tx-1' });
  assert.match(markers.active(s.tool).problems.join(), /workflows_and_pipelines\/\.platform-version\.json is missing/);
  put('workflows_and_pipelines', { version: '2.0.0', txid: 'tx-0' });
  assert.match(markers.active(s.tool).problems.join(), /disagree/);
  assert.throws(() => markers.requireConsistent(s.tool), (e) => e.code === 'MARKERS_INCONSISTENT' && /doctor --repair/.test(e.message));
  put('workflows_and_pipelines', '{bad');
  assert.match(markers.active(s.tool).problems.join(), /not JSON/);
  put('workflows_and_pipelines', { version: '2.1.0', txid: 'tx-1' });
  assert.deepStrictEqual([markers.active(s.tool).state, markers.requireConsistent(s.tool)], ['ok', '2.1.0']);
});

test('compatibility: Node range, upgradeFrom, MAJOR gate, schemas on disk newer than supported', () => {
  const mf = (v, extra = {}) => ({ version: v, requires: { node: '>=22.0.0' }, compatibility: { upgradeFrom: '>=2.0.0 <3.0.0' }, contracts: { configVersion: 1, dataSchemas: { 'modules.json': 1, 'automation_state.json': 2 } }, ...extra });
  assert.deepStrictEqual(check({ manifest: mf('2.1.0'), active: '2.0.0', node: '22.0.0' }), { ok: true, problems: [], major: false, direction: 'upgrade' });
  assert.strictEqual(check({ manifest: mf('2.1.0'), active: null, node: '22.0.0' }).direction, 'install');
  assert.match(check({ manifest: mf('2.1.0'), active: '2.0.0', node: '16.20.0' }).problems.join(), /Node 16\.20\.0 does not satisfy/);
  assert.match(check({ manifest: mf('2.1.0'), active: '2.0.0', node: '20.0.0' }).problems.join(), /Node 20\.0\.0 does not satisfy 2\.1\.0's requirement >=22\.0\.0/, 'D12: Node 20 is below the floor');
  assert.match(check({ manifest: mf('2.5.0', { compatibility: { upgradeFrom: '>=2.3.0 <3.0.0' } }), active: '2.1.0', node: '22.0.0' }).problems.join(), /cannot be installed over 2\.1\.0 \(it upgrades from >=2\.3\.0 <3\.0\.0\)/);
  const maj = check({ manifest: mf('3.0.0', { compatibility: { upgradeFrom: '>=2.0.0 <4.0.0' } }), active: '2.9.0', node: '22.0.0' });
  assert.ok(maj.major && /--allow-major/.test(maj.problems.join()));
  assert.ok(check({ manifest: mf('3.0.0', { compatibility: { upgradeFrom: '>=2.0.0 <4.0.0' } }), active: '2.9.0', node: '22.0.0', allowMajor: true }).ok);
  const down = check({ manifest: mf('2.0.0'), active: '2.1.0', node: '22.0.0', onDisk: { 'automation_state.json': 3, 'modules.json': 1, configVersion: 2 } });
  assert.strictEqual(down.direction, 'downgrade');
  assert.match(down.problems.join(), /automation_state\.json on disk is schema 3; 2\.0\.0 reads only up to 2/);
  assert.match(down.problems.join(), /configVersion 2; 2\.0\.0 reads only up to 1/);
});
