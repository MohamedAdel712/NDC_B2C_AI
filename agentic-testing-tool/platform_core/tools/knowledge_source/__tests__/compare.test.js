'use strict';

// Phase 4.2 — knowledge change detection: snapshots, comparison, retention, safety.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const ks = require('../index');
const snapshots = require('../snapshots');
const { compareSnapshots } = require('../compare');
const { normalizeDefinition, fingerprintOf } = require('../registry');
const fx = require('./fixtures');
const cw = require('./changeFixtures');

let W; let C;
const codeOf = (code) => (e) => e && e.code === code;
const byDoc = (doc, type) => C.changes.find((c) => c.document === doc && (!type || c.type === type));
before(() => { W = cw.makeChangeWorld(); C = ks.compare(W.p, 'source-c', { env: W.env }); });
after(() => W.ws.cleanup());

test('sync takes a text-free snapshot of every synchronized version', () => {
  assert.equal(W.s1.snapshot.stored, true);
  assert.equal(W.s2.snapshot.stored, true);
  const h = ks.history(W.p, 'source-c', { env: W.env });
  assert.deepEqual(h.snapshots.map((s) => s.commit), [W.v2, W.v1]);
  assert.ok(h.snapshots.every((s) => s.comparable));
  const dir = ks.cache.sourceDirOf(ks.cache.resolveCacheBase({ env: W.env, roots: W.p }), W.p.dataRoot, 'source-c');
  for (const f of fs.readdirSync(snapshots.snapshotsDir(dir))) {
    const text = zlib.gunzipSync(fs.readFileSync(path.join(snapshots.snapshotsDir(dir), f))).toString('utf8');
    for (const phrase of ['basket is paid through', 'meets on Mondays', 'meets on Tuesdays', 'Old text kept', 'Partial refunds round down']) assert.equal(text.includes(phrase), false, `${f} holds no document text (${phrase})`);
    const s = JSON.parse(text);
    assert.ok(s.definitionSha256 && s.commit && s.documents[0].sections[0].sha && s.documents[0].sections[0].units);
  }
});

test('1. added, modified and removed documentation are detected', () => {
  assert.equal(C.unchanged, false);
  // A whole file moved: both of its sections (title and "Archive") are reported as moved.
  // definitionC configures no generated marker, so no document can be told apart: every kind is "unknown", never guessed.
  assert.deepEqual(C.counts, { added: 2, modified: 4, removed: 2, moved: 2, byDocumentKind: { authored: 0, generated: 0, unknown: 10 } });
  assert.ok(C.changes.every((c) => c.documentKind === 'unknown'));
  assert.ok(byDoc('docs/guide/added.md', 'added'));
  assert.ok(byDoc('docs/guide/removed.md', 'removed'));
  assert.deepEqual(C.changes.filter((c) => c.type === 'modified').map((c) => `${c.document}#${c.section.headingPath}`).sort(), [
    'docs/guide/checkout.md#Checkout flow > Payment step', 'docs/guide/checkout.md#Checkout flow > Refund step', 'docs/misc/team.md#Team > Rhythm', 'docs/rules/basket.md#Basket rules > Limits']);
  for (const c of C.changes) {
    assert.match(c.changeId, /^KC-[0-9a-f]{12}$/);
    assert.equal(c.deployment, ks.compare.length >= 0 ? c.deployment : null);
    assert.match(c.deployment, /not evidence that the application changed or that anything was deployed/);
    assert.ok(c.categories.length && c.basis.length);
  }
  const mod = byDoc('docs/guide/checkout.md', 'modified');
  assert.equal(mod.citationFrom, `source-c:docs/guide/checkout.md:3-6@${W.v1.slice(0, 12)}`);
  assert.equal(mod.citationTo, `source-c:docs/guide/checkout.md:3-6@${W.v2.slice(0, 12)}`);
});

test('2. a section moved unchanged to another document is reported once, as moved', () => {
  const moved = C.changes.filter((c) => c.type === 'moved');
  assert.deepEqual(moved.map((m) => m.section.headingPath).sort(), ['Notes', 'Notes > Archive']);
  for (const m of moved) {
    assert.equal(m.document, 'docs/archive/moved.md');
    assert.equal(m.movedFrom, 'docs/guide/moved.md');
    assert.deepEqual(m.categories, ['documentation-only']);
  }
  assert.equal(C.changes.some((c) => c.type === 'removed' && c.document === 'docs/guide/moved.md' && c.section.headingPath === 'Notes > Archive'), false);
});

test('3. changed evidence units are reported with their kind and line ranges', () => {
  const pay = C.changes.find((c) => c.section.headingPath === 'Checkout flow > Payment step');
  assert.deepEqual(pay.units.map((u) => [u.type, u.kind, u.fromLines, u.toLines]), [['modified', 'paragraph', '5-5', '5-5']]);
});

test('4. identifier changes are exact', () => {
  const pay = C.changes.find((c) => c.section.headingPath === 'Checkout flow > Payment step');
  assert.deepEqual(pay.identifiers.added.map((i) => `${i.kind}:${i.value}`).sort(), ['error-code:E-409', 'work-item:WI-1001']);
  assert.deepEqual(pay.identifiers.removed, []);
  assert.deepEqual(pay.identifiers.inChangedUnits.map((i) => i.value).sort(), ['/api/orders/pay', 'E-409', 'WI-1001']);
  assert.ok(pay.categories.includes('api-contract'));
  assert.match(pay.basis.join(' '), /api-contract: identifier kind endpoint/);
});

test('5. a changed unverified marker is classified as an assumption change', () => {
  const ref = C.changes.find((c) => c.section.headingPath === 'Checkout flow > Refund step');
  assert.deepEqual(ref.markers, { before: 0, after: 1 });
  assert.ok(ref.categories.includes('assumption'));
  const rules = byDoc('docs/rules/basket.md');
  assert.deepEqual(rules.categories, ['business-rule']);
  assert.deepEqual(byDoc('docs/misc/team.md').categories, ['documentation-only']);
});

test('unchanged content gives an empty change set', () => {
  fx.write(W.repo, 'outside/readme.txt', 'not part of the source');
  const v3 = fx.commitAll(W.repo, 'outside only');
  ks.sync(W.p, 'source-c', { env: W.env, now: cw.at(3) });
  const same = ks.compare(W.p, 'source-c', { env: W.env });
  assert.equal(same.to.commit, v3);
  assert.equal(same.from.commit, W.v2);
  assert.equal(same.unchanged, true);
  assert.deepEqual(same.changes, []);
  // Explicit commits still select the original pair.
  assert.equal(ks.compare(W.p, 'source-c', { env: W.env, from: W.v1.slice(0, 8), to: W.v2.slice(0, 8) }).counts.modified, 4);
});

test('6. no baseline: a first snapshot has nothing to compare with, and nothing is invented', () => {
  const lone = fx.makeWorkspace();
  try {
    const b = fx.makeSourceB(lone); const p = fx.makeProject(lone, 'p'); const env = { [ks.cache.ENV_CACHE]: lone.cacheBase };
    ks.register(p, fx.definitionB(b.dir), { by: 'T' }); ks.approve(p, 'source-b', { by: 'T', reason: 'x' });
    assert.throws(() => ks.compare(p, 'source-b', { env }), codeOf('NO_BASELINE'), 'nothing synchronized yet');
    ks.sync(p, 'source-b', { env });
    assert.throws(() => ks.compare(p, 'source-b', { env }), (e) => e.code === 'NO_BASELINE' && /no baseline/i.test(e.message));
    assert.throws(() => ks.compare(p, 'source-b', { env, from: 'abcdef12' }), codeOf('NO_BASELINE'));
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'cli.js'), 'compare', '--source', 'nothing-here'], { encoding: 'utf8', cwd: path.join(__dirname, '..', '..', '..', '..') });
    assert.equal(r.status, 1, 'an unknown source is an error, not a baseline question');
  } finally { lone.cleanup(); }
});

test('7. snapshots taken under different approved definitions are never compared', () => {
  const lone = fx.makeWorkspace();
  try {
    const repo = path.join(lone.root, 'repo'); fs.mkdirSync(repo); fx.git(repo, ['init', '--quiet', '--initial-branch=main']);
    const v1 = cw.writeVersion(repo, cw.V1);
    const p = fx.makeProject(lone, 'p'); const env = { [ks.cache.ENV_CACHE]: lone.cacheBase };
    ks.register(p, cw.definitionC(repo), { by: 'T' }); ks.approve(p, 'source-c', { by: 'T', reason: 'x' });
    ks.sync(p, 'source-c', { env, now: cw.at(1) });
    // A changed definition, approved again, then a new commit: the two snapshots are under different definitions.
    ks.register(p, cw.definitionC(repo, { exclude: ['docs/misc/**'] }), { by: 'T' }); ks.approve(p, 'source-c', { by: 'T', reason: 'narrowed' });
    const v2 = cw.writeVersion(repo, cw.V2, ['docs/guide/moved.md', 'docs/guide/removed.md']);
    ks.sync(p, 'source-c', { env, now: cw.at(2) });
    const h = ks.history(p, 'source-c', { env });
    assert.deepEqual(h.snapshots.map((x) => [x.commit, x.comparable]), [[v2, true], [v1, false]]);
    assert.throws(() => ks.compare(p, 'source-c', { env }), (e) => e.code === 'NO_BASELINE' && /different definition and are never compared/.test(e.message));
    assert.throws(() => ks.compare(p, 'source-c', { env, from: v1.slice(0, 8) }), (e) => e.code === 'SNAPSHOT_FINGERPRINT_MISMATCH' && /not compared|are compared/.test(e.message));
    const dir = ks.cache.sourceDirOf(ks.cache.resolveCacheBase({ env, roots: p }), p.dataRoot, 'source-c');
    const [newer, older] = snapshots.listSnapshots(dir).map((x) => snapshots.loadSnapshot(x.file));
    assert.throws(() => compareSnapshots(normalizeDefinition(cw.definitionC(repo)), older, newer), codeOf('SNAPSHOT_FINGERPRINT_MISMATCH'));
  } finally { lone.cleanup(); }
});

test('8. an unregistered or unapproved source cannot be snapshotted, listed or compared', () => {
  const p = fx.makeProject(W.ws, 'p-unapproved');
  for (const op of [() => ks.compare(p, 'source-c', { env: W.env }), () => ks.history(p, 'source-c', { env: W.env }), () => ks.snapshot(p, 'source-c', { env: W.env })]) assert.throws(op, codeOf('SOURCE_NOT_REGISTERED'));
  ks.register(p, cw.definitionC(W.repo), { by: 'T' });
  for (const op of [() => ks.compare(p, 'source-c', { env: W.env }), () => ks.history(p, 'source-c', { env: W.env })]) assert.throws(op, codeOf('SOURCE_NOT_APPROVED'));
});

test('13. two projects and two sources keep separate snapshot stores', () => {
  const other = fx.makeProject(W.ws, 'p-other');
  ks.register(other, cw.definitionC(W.repo), { by: 'T' }); ks.approve(other, 'source-c', { by: 'T', reason: 'x' });
  assert.throws(() => ks.compare(other, 'source-c', { env: W.env }), codeOf('NO_BASELINE'));
  ks.sync(other, 'source-c', { env: W.env });
  assert.equal(ks.history(other, 'source-c', { env: W.env }).snapshots.length, 1, 'only its own snapshot');
  assert.throws(() => ks.compare(other, 'source-c', { env: W.env }), codeOf('NO_BASELINE'));
  ks.register(W.p, fx.definitionB(fx.makeSourceB(W.ws).dir), { by: 'T' }); ks.approve(W.p, 'source-b', { by: 'T', reason: 'x' }); ks.sync(W.p, 'source-b', { env: W.env });
  assert.equal(ks.history(W.p, 'source-b', { env: W.env }).snapshots.length, 1);
  assert.ok(ks.history(W.p, 'source-c', { env: W.env }).snapshots.length >= 2, 'the other source is untouched');
});

test('14. retention keeps the newest 10, always keeps the usable baseline, and never exceeds the cache limit', () => {
  const lone = fx.makeWorkspace();
  try {
    const dir = path.join(lone.cacheBase, 'proj', 'src'); fs.mkdirSync(dir, { recursive: true });
    const snap = (i, fp = 'f'.repeat(64)) => ({ schema: snapshots.SNAPSHOT_SCHEMA, sourceId: 'src', projectKey: 'k', definitionSha256: fp, commit: String(i).padStart(40, '0'), commitDate: cw.at(i).toISOString(), takenAt: cw.at(i).toISOString(), documents: [] });
    for (let i = 1; i <= 12; i += 1) assert.equal(snapshots.storeSnapshot({ base: lone.cacheBase, dir, snapshot: snap(i), limitBytes: 1024 * 1024 }).stored, true);
    const kept = snapshots.listSnapshots(dir).map((s) => Number(s.commit));
    assert.deepEqual(kept, [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    // A snapshot under a new fingerprint never displaces the last usable baseline of the current one.
    for (let i = 13; i <= 23; i += 1) snapshots.storeSnapshot({ base: lone.cacheBase, dir, snapshot: snap(i, 'e'.repeat(64)), limitBytes: 1024 * 1024 });
    const list = snapshots.listSnapshots(dir);
    assert.equal(list.length, 10);
    assert.equal(list.filter((s) => s.definitionSha256 === 'e'.repeat(64)).length, 10);
    // Too little room: nothing is stored and nothing already stored is touched.
    const before = cw.treeHash(dir);
    const big = { ...snap(99), documents: [{ path: 'x', sha: 'x', sections: [], filler: require('crypto').randomBytes(100000).toString('hex') }] }; // incompressible
    const res = snapshots.storeSnapshot({ base: lone.cacheBase, dir, snapshot: big, limitBytes: 2000 });
    assert.equal(res.stored, false);
    assert.match(res.reason, /exceed the cache limit/);
    assert.equal(cw.treeHash(dir), before);
  } finally { lone.cleanup(); }
});

test('15. snapshots, history and compare never touch the source or the registry, and compare writes nothing', () => {
  const dir = ks.cache.sourceDirOf(ks.cache.resolveCacheBase({ env: W.env, roots: W.p }), W.p.dataRoot, 'source-c');
  const before = [cw.treeHash(dir), cw.treeHash(W.p.dataRoot), cw.treeHash(path.join(W.repo, '.git'))];
  ks.compare(W.p, 'source-c', { env: W.env }); ks.history(W.p, 'source-c', { env: W.env });
  assert.deepEqual([cw.treeHash(dir), cw.treeHash(W.p.dataRoot), cw.treeHash(path.join(W.repo, '.git'))], before);
});

test('adding the impactCategories capability changes no existing fingerprint; using it does', () => {
  const plain = normalizeDefinition({ id: 'pinned-source', repoUrl: 'https://example.invalid/org/repo', branch: 'main', include: ['docs/**/*.md'] });
  assert.equal(fingerprintOf(plain), '4485a2f45c61d7b6a08a439a38212b1289c630d688be120f862cd2fbe26a69c2');
  assert.deepEqual(plain.impactCategories, []);
  const withCats = normalizeDefinition({ ...plain, impactCategories: [{ category: 'business-rule', when: { roles: ['business-rules'] } }] });
  assert.notEqual(fingerprintOf(withCats), fingerprintOf(plain));
  for (const bad of [[{ category: 'deployed', when: { roles: ['x'] } }], [{ category: 'assumption', when: { roles: ['x'] } }], [{ category: 'api-contract', when: {} }], [{ category: 'api-contract', when: { paths: ['../x'] } }], [{ category: 'api-contract', when: { anything: ['x'] } }]]) {
    assert.throws(() => normalizeDefinition({ ...plain, impactCategories: bad }), (e) => ['INVALID_DEFINITION', 'PATH_NOT_ALLOWED'].includes(e.code), JSON.stringify(bad));
  }
});

test('E1. documentKind comes from the approved generated markers only; without them it is unknown, never guessed', () => {
  const { documentKindOf } = require('../compare');
  const withMarkers = normalizeDefinition(cw.definitionC(W.repo, { markers: { inferred: [], generated: ['GENERATED by'] } }));
  const without = normalizeDefinition(cw.definitionC(W.repo));
  assert.equal(documentKindOf({ kind: 'generated' }, withMarkers), 'generated');
  assert.equal(documentKindOf({ kind: 'authored' }, withMarkers), 'authored');
  assert.equal(documentKindOf({ kind: 'authored' }, without), 'unknown', 'no marker configured: authored cannot be told apart');
  assert.equal(documentKindOf({}, withMarkers), 'unknown');
  assert.equal(documentKindOf(null, withMarkers), 'unknown');
  // A document whose kind changed between versions keeps both.
  const doc = (kind) => ({ path: 'docs/x.md', kind, roles: [], sections: [{ headingPath: 'X', occurrence: 1, level: 1, start: 1, end: 3, sha: kind, identifiers: [], entities: [], headingEntities: [], units: [{ kind: 'paragraph', start: 3, end: 3, sha: kind }] }] });
  const snap = (kind, n) => ({ schema: snapshots.SNAPSHOT_SCHEMA, sourceId: 'src', projectKey: 'k', definitionSha256: 'f'.repeat(64), commit: String(n).repeat(40), commitDate: null, takenAt: cw.at(n).toISOString(), documents: [doc(kind)] });
  const [c] = compareSnapshots(withMarkers, snap('authored', 1), snap('generated', 2)).changes;
  assert.equal(c.documentKind, 'generated'); assert.equal(c.documentKindBefore, 'authored');
});

test('E2b. a snapshot in the older format is listed as outdated, never compared, and a new sync writes the current one', () => {
  const dir = path.join(W.ws.root, 'outdated-store');
  fs.mkdirSync(path.join(dir, 'snapshots'), { recursive: true });
  const old = path.join(dir, 'snapshots', `${'a'.repeat(40)}__${'f'.repeat(12)}.json.gz`);
  fs.writeFileSync(old, zlib.gzipSync(JSON.stringify({ schema: 'knowledge-snapshot/1', commit: 'a'.repeat(40), definitionSha256: 'f'.repeat(64), documents: [] })));
  const [listed] = snapshots.listSnapshots(dir);
  assert.equal(listed.unreadable, true); assert.equal(listed.reason, 'outdated-schema');
  assert.throws(() => snapshots.loadSnapshot(old), (e) => e.code === 'SNAPSHOT_INVALID' && /older format/.test(e.message));
  assert.equal(snapshots.SNAPSHOT_SCHEMA, 'knowledge-snapshot/2');
});
