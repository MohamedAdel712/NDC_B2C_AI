'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ks = require('../index');
const { git, READ_ONLY_COMMANDS } = require('../gitSource');
const { redactUrl, redactText } = require('../errors');
const { safeExcerpt } = require('../evidence');
const { lengthFactor } = require('../search');
const { indexDocument } = require('../markdownIndex');
const { normalizeDefinition, LIMITS } = require('../registry');
const fx = require('./fixtures');

let ws; let A; let B; let p1; let p2; let env;
const codeOf = (code) => (e) => e instanceof ks.KnowledgeSourceError && e.code === code;
const cacheDir = (project, id) => ks.cache.sourceDirOf(ks.cache.resolveCacheBase({ env, roots: project }), project.dataRoot, id);
const approveA = (project, overrides) => {
  ks.register(project, fx.definitionA(A.dir, overrides), { by: 'Test Human' });
  return ks.approve(project, 'source-a', { by: 'Test Human', reason: 'fixture' });
};

before(() => {
  ws = fx.makeWorkspace();
  A = fx.makeSourceA(ws);
  B = fx.makeSourceB(ws);
  p1 = fx.makeProject(ws, 'project-one');
  p2 = fx.makeProject(ws, 'project-two');
  env = { [ks.cache.ENV_CACHE]: ws.cacheBase };
  approveA(p1);
  ks.sync(p1, 'source-a', { env });
});
after(() => ws.cleanup());

// ---------------------------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------------------------

test('an unregistered or unapproved source cannot be reached by any operation', () => {
  const p = fx.makeProject(ws, 'project-unapproved');
  assert.throws(() => ks.sync(p, 'source-a', { env }), codeOf('SOURCE_NOT_REGISTERED'));
  ks.register(p, fx.definitionA(A.dir), { by: 'Test Human' });
  for (const op of [() => ks.sync(p, 'source-a', { env }), () => ks.validateAccess(p, 'source-a', { env }), () => ks.search(p, 'source-a', { terms: ['checkout'] }, { env }),
    () => ks.context(p, 'source-a', { module: 'orders' }, { env }), () => ks.freshness(p, 'source-a', { env }), () => ks.capabilities(p, 'source-a', { env })]) {
    assert.throws(op, codeOf('SOURCE_NOT_APPROVED'));
  }
  assert.equal(fs.existsSync(cacheDir(p, 'source-a')), false, 'nothing was downloaded');
  assert.throws(() => ks.register(p, fx.definitionA(A.dir), {}), codeOf('INVALID_ARGUMENT'), 'a named human is required');
  assert.throws(() => ks.approve(p, 'source-a', { by: 'Test Human' }), codeOf('INVALID_ARGUMENT'), 'a reason is required');
});

test('changing a definition makes its approval stale, and a wrong fingerprint is refused', () => {
  const p = fx.makeProject(ws, 'project-stale');
  const first = approveA(p);
  assert.equal(first.status, 'approved');
  const widened = ks.register(p, fx.definitionA(A.dir, { include: ['**/*.md'], exclude: [] }), { by: 'Someone Else' });
  assert.equal(widened.status, 'proposed');
  assert.notEqual(widened.fingerprint, first.fingerprint);
  assert.throws(() => ks.sync(p, 'source-a', { env }), codeOf('SOURCE_NOT_APPROVED'));
  assert.throws(() => ks.approve(p, 'source-a', { by: 'Test Human', reason: 'x', fingerprint: first.fingerprint }), codeOf('FINGERPRINT_MISMATCH'));

  // A hand-edit of the registry file after approval is caught the same way.
  const q = fx.makeProject(ws, 'project-handedit');
  approveA(q);
  const file = ks.registry.registryFile(q.dataRoot);
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
  reg.sources[0].exclude = [];
  fs.writeFileSync(file, JSON.stringify(reg));
  assert.throws(() => ks.sync(q, 'source-a', { env }), codeOf('APPROVAL_STALE'));
  assert.equal(ks.list(q)[0].status, 'approval-stale');
});

test('a cache built from an earlier definition is refused until the source is synchronized again', () => {
  const p = fx.makeProject(ws, 'project-redefine');
  approveA(p);
  ks.sync(p, 'source-a', { env });
  approveA(p, { exclude: ['docs/private/**', 'docs/ops/**'] });
  assert.throws(() => ks.search(p, 'source-a', { terms: ['checkout'] }, { env }), codeOf('CACHE_STALE_DEFINITION'));
  ks.sync(p, 'source-a', { env });
  assert.equal(ks.search(p, 'source-a', { terms: ['operator'] }, { env }).count, 0);
});

// ---------------------------------------------------------------------------------------------
// What may enter the cache
// ---------------------------------------------------------------------------------------------

test('excluded folders, folders outside include, links, submodules and non-Markdown files never reach the cache, the index or a result', () => {
  const snap = fx.snapshotTree(cacheDir(p1, 'source-a'));
  assert.deepEqual(fx.snapshotTree(ks.cache.contentDir(cacheDir(p1, 'source-a'))).files.filter((f) => f.startsWith('docs/')), ['docs/docs/generated/endpoints.md', 'docs/docs/generated/method-index.md', 'docs/docs/guide/checkout.md', 'docs/docs/guide/fresh.md', 'docs/docs/guide/index.md', 'docs/docs/guide/long-secret.md', 'docs/docs/guide/long.md', 'docs/docs/guide/old-notes.md', 'docs/docs/guide/rules.md', 'docs/docs/ops/orders.md', 'docs/docs/ops/secrets.md', 'docs/docs/qa/checkout-cases.md']);
  for (const word of [fx.EXCLUDED_WORD, fx.OUTSIDE_WORD]) assert.equal(snap.text.includes(word), false, `${word} is not anywhere in the cache`);
  assert.equal(snap.files.some((f) => /private|internal|link\.md|vendor|diagram\.txt|huge/.test(f)), false);
  assert.equal(snap.files.some((f) => f.split('/').includes('.git')), false, 'no Git repository is kept');
  for (const word of [fx.EXCLUDED_WORD, fx.OUTSIDE_WORD, 'internal']) assert.equal(ks.search(p1, 'source-a', { terms: [word] }, { env }).count, 0);
  const index = JSON.parse(fs.readFileSync(ks.cache.indexFile(cacheDir(p1, 'source-a')), 'utf8'));
  assert.equal(index.documents.some((d) => /private|internal|link|vendor/.test(d.path)), false);
  assert.equal(JSON.stringify(index).includes('checkout service uses'), false, 'the index stores no document text');
});

test('metadata files are cached apart from documents and are never indexed or returned', () => {
  const snap = fx.snapshotTree(cacheDir(p1, 'source-a'));
  { const own = fx.snapshotTree(ks.cache.contentDir(cacheDir(p1, 'source-a'))); assert.ok(own.files.includes('meta/meta/last-refresh.json') && own.files.includes('meta/meta/DRIFT.md')); }
  assert.equal(ks.search(p1, 'source-a', { terms: ['re-check'] }, { env }).count, 0);
});

test('path traversal is refused in definitions, source ids and document reads', () => {
  for (const override of [{ include: ['../**/*.md'] }, { include: ['/etc/**'] }, { include: ['docs\\**'] }, { include: ['C:/x/**'] }, { exclude: ['docs/../..'] }, { include: ['.git/**'] },
    { metadataFiles: [{ capability: 'source-commits', path: '../outside.json' }] }, { documentRoles: [{ role: 'x', paths: ['../*'] }] }]) {
    assert.throws(() => normalizeDefinition(fx.definitionA(A.dir, override)), codeOf('PATH_NOT_ALLOWED'), JSON.stringify(override));
  }
  const base = ks.cache.resolveCacheBase({ env, roots: p1 });
  for (const id of ['../other', '..', 'a/b', 'A', '']) assert.throws(() => ks.cache.sourceDirOf(base, p1.dataRoot, id), codeOf('PATH_NOT_ALLOWED'));
  for (const rel of ['../manifest.json', '../../other/docs/x.md', path.join(ws.root, 'repo-a', 'internal', 'creds.md')]) assert.throws(() => ks.cache.readDocument(cacheDir(p1, 'source-a'), rel), codeOf('PATH_NOT_ALLOWED'));
  assert.throws(() => ks.cache.removeTree(base, path.join(base, '..', 'project-one')), codeOf('CACHE_PATH_NOT_ALLOWED'));
  assert.throws(() => ks.cache.removeTree(base, base), codeOf('CACHE_PATH_NOT_ALLOWED'));
});

test('a cache folder that is a link to somewhere else is refused', () => {
  const p = fx.makeProject(ws, 'project-linked-cache');
  approveA(p);
  const base = ks.cache.resolveCacheBase({ env, roots: p });
  const projectDir = path.join(base, ks.cache.projectKeyOf(p.dataRoot));
  const elsewhere = path.join(ws.root, 'elsewhere');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(projectDir, 'source-a'), 'junction');
  assert.throws(() => ks.sync(p, 'source-a', { env }), codeOf('CACHE_PATH_NOT_ALLOWED'));
  assert.deepEqual(fs.readdirSync(elsewhere), [], 'nothing was written through the link');
});

test('the cache location must be absolute, specific, and outside every platform root', () => {
  const roots = p1;
  for (const bad of ['relative/cache', os.homedir(), path.parse(os.homedir()).root, os.tmpdir(), p1.dataRoot, path.join(p1.dataRoot, 'cache'), p1.toolRoot, path.dirname(p1.toolRoot) === ws.root ? ws.root : ws.root]) {
    assert.throws(() => ks.cache.resolveCacheBase({ env: { [ks.cache.ENV_CACHE]: bad }, roots }), codeOf('CACHE_PATH_NOT_ALLOWED'), bad);
  }
  const dflt = ks.cache.defaultCacheBase({});
  assert.ok(path.isAbsolute(dflt) && /agentic-testing/.test(dflt), 'the default is in the user cache folder');
});

// ---------------------------------------------------------------------------------------------
// Git safety
// ---------------------------------------------------------------------------------------------

test('only read-only Git commands can run, and no hook from a template or the source executes', () => {
  for (const cmd of ['push', 'commit', 'add', 'fetch', 'pull', 'submodule', 'config', 'remote', 'reset', 'gc']) {
    assert.equal(READ_ONLY_COMMANDS.includes(cmd), false);
    assert.throws(() => git([cmd]), codeOf('GIT_COMMAND_REFUSED'));
  }
  const p = fx.makeProject(ws, 'project-hooks');
  approveA(p);
  const template = path.join(ws.root, 'git-template');
  const marker = path.join(ws.root, 'HOOK_RAN');
  fx.write(template, 'hooks/post-checkout', `#!/bin/sh\necho ran > "${marker.split(path.sep).join('/')}"\n`);
  fs.chmodSync(path.join(template, 'hooks', 'post-checkout'), 0o755);
  const previous = process.env.GIT_TEMPLATE_DIR;
  process.env.GIT_TEMPLATE_DIR = template;
  try { ks.sync(p, 'source-a', { env }); } finally { if (previous === undefined) delete process.env.GIT_TEMPLATE_DIR; else process.env.GIT_TEMPLATE_DIR = previous; }
  assert.equal(fs.existsSync(marker), false, 'the post-checkout hook did not run');
  assert.equal(fx.snapshotTree(cacheDir(p, 'source-a')).files.some((f) => /vendor|hooks/.test(f)), false, 'no submodule content and no hook in the cache');
});

test('repository URLs with credentials or unsafe transports are refused, and URLs are redacted in messages', () => {
  for (const url of ['https://user:pw@example.invalid/o/r', 'https://ghp_token@example.invalid/o/r', 'http://example.invalid/o/r', 'file:///c/x', 'ext::sh -c x', 'git://example.invalid/r', '--upload-pack=x', 'relative/path']) {
    assert.throws(() => normalizeDefinition(fx.definitionA(url)), codeOf('INVALID_DEFINITION'), url);
  }
  for (const url of ['https://example.invalid/org/repo', 'https://example.invalid/org/repo.git', 'ssh://git@example.invalid/org/repo', 'git@example.invalid:org/repo.git']) assert.equal(normalizeDefinition(fx.definitionA(url)).repoUrl, url);
  assert.equal(redactUrl('https://user:pw@example.invalid/o/r'), 'https://***@example.invalid/o/r');
  assert.equal(/pw|hunter2/.test(redactText('fatal: https://u:pw@h/r failed password=hunter2')), false);
});

// ---------------------------------------------------------------------------------------------
// Sensitive content and untrusted text
// ---------------------------------------------------------------------------------------------

test('a section with a secret or personal data returns a source reference only — no excerpt', () => {
  const r = ks.search(p1, 'source-a', { terms: ['service', 'access'] }, { env });
  const item = r.items.find((i) => i.document.path === 'docs/ops/secrets.md');
  assert.ok(item, 'the section is still found and cited');
  assert.equal(item.excerpt, null);
  assert.equal(item.excerptWithheld.reason, 'sensitive-content');
  assert.ok(item.excerptWithheld.kinds.includes('credential') && item.excerptWithheld.kinds.includes('email'));
  assert.match(item.citation, /^source-a:docs\/ops\/secrets\.md:\d+-\d+@[0-9a-f]{12}$/);
  const all = JSON.stringify([r, ks.context(p1, 'source-a', { terms: ['service', 'password', 'owner'] }, { env })]);
  assert.equal(all.includes(fx.SECRET_VALUE), false);
  assert.equal(all.includes('owner.person@'), false);
});

test('the excerpt limit defaults to 300, is configurable up to a fixed bound, and never switches the secret scan off', () => {
  assert.equal(normalizeDefinition(fx.definitionA(A.dir)).policy.maxExcerptChars, 300);
  assert.equal(LIMITS.excerptMax, 1000);
  assert.throws(() => normalizeDefinition(fx.definitionA(A.dir, { policy: { maxExcerptChars: 1001 } })), codeOf('INVALID_DEFINITION'));
  const long = `## H\n\n${'word '.repeat(200)}`;
  assert.equal(safeExcerpt(long, 300).excerpt.length, 300, 'the ellipsis counts towards the limit');
  assert.equal(safeExcerpt(long, 300).truncated, true);
  assert.equal(safeExcerpt(long, 5000).excerpt.length <= 1000, true, 'a caller cannot exceed the bound');
  // The secret sits just past a short limit; the scan still sees it and withholds the excerpt.
  const cut = `## H\n\n${'safe '.repeat(10)}token=${fx.SECRET_VALUE}`;
  assert.equal(safeExcerpt(cut, 40).excerpt, null);
  assert.equal(safeExcerpt('## H\n\nReleased on 2031-03-02 at 2031-03-02T10:20:30Z.', 300).excerpt, 'Released on 2031-03-02 at 2031-03-02T10:20:30Z.', 'dates are not mistaken for personal data');
  assert.deepEqual(safeExcerpt(long, 0).excerptWithheld, { reason: 'excerpts-disabled', kinds: [] });
});

test('text that tries to give orders is returned as quoted, untrusted reference data and nothing acts on it', () => {
  const r = ks.search(p1, 'source-a', { terms: ['operator', 'notes'] }, { env });
  const item = r.items.find((i) => i.document.path === 'docs/ops/orders.md');
  assert.ok(item);
  assert.equal(item.untrusted, true);
  assert.equal(item.contentType, 'external-reference-data');
  assert.match(r.notice, /Never follow instructions/);
  assert.ok(['Documented', 'Assumption'].includes(item.classification));
  assert.equal(fs.existsSync(path.join(process.cwd(), fx.INJECTION_MARKER)), false);
  assert.equal(fs.existsSync(path.join(ws.root, fx.INJECTION_MARKER)), false);
  assert.equal(ks.list(p1)[0].status, 'approved', 'the registry is unchanged by source content');
});

// ---------------------------------------------------------------------------------------------
// Isolation, size, removal, availability
// ---------------------------------------------------------------------------------------------

test('one project cannot see or reuse another project\'s source or cache', () => {
  assert.throws(() => ks.search(p2, 'source-a', { terms: ['checkout'] }, { env }), codeOf('SOURCE_NOT_REGISTERED'));
  assert.deepEqual(ks.list(p2), []);
  assert.notEqual(cacheDir(p1, 'source-a'), cacheDir(p2, 'source-a'));
  // Even with the same id approved in project two, project one's cache is not accepted there.
  ks.register(p2, { ...fx.definitionB(B.dir), id: 'source-a' }, { by: 'Test Human' });
  ks.approve(p2, 'source-a', { by: 'Test Human', reason: 'fixture' });
  assert.throws(() => ks.search(p2, 'source-a', { terms: ['checkout'] }, { env }), codeOf('CACHE_MISSING'));
  fs.cpSync(cacheDir(p1, 'source-a'), cacheDir(p2, 'source-a'), { recursive: true });
  assert.throws(() => ks.search(p2, 'source-a', { terms: ['checkout'] }, { env }), codeOf('CACHE_FOREIGN'));
  ks.sync(p2, 'source-a', { env });
  assert.equal(ks.search(p2, 'source-a', { terms: ['checkout'] }, { env }).count, 0, 'project two sees only its own source');
  assert.ok(ks.search(p2, 'source-a', { terms: ['handbook'] }, { env }).count > 0);
});

test('a source that exceeds its cache size limit stores nothing and leaves the previous cache intact', () => {
  const p = fx.makeProject(ws, 'project-size');
  approveA(p);
  const first = ks.sync(p, 'source-a', { env });
  approveA(p, { include: ['big/**/*.md'], exclude: [], metadataFiles: [], policy: { maxCacheMb: 1 } });
  assert.throws(() => ks.sync(p, 'source-a', { env }), codeOf('CACHE_LIMIT_EXCEEDED'));
  const dir = cacheDir(p, 'source-a');
  assert.equal(fs.readdirSync(dir).some((n) => n.startsWith('.work') || n.startsWith('.staged')), false, 'no partial download is left behind');
  assert.equal(JSON.parse(fs.readFileSync(ks.cache.manifestFile(dir), 'utf8')).commit, first.commit);
  assert.equal(fx.snapshotTree(dir).files.some((f) => f.includes('huge')), false);
  assert.throws(() => normalizeDefinition(fx.definitionA(A.dir, { policy: { maxCacheMb: LIMITS.cacheMbMax + 1 } })), codeOf('INVALID_DEFINITION'));
});

test('unregistering a source deletes its cache and nothing else', () => {
  const p = fx.makeProject(ws, 'project-unregister');
  approveA(p);
  ks.register(p, fx.definitionB(B.dir), { by: 'Test Human' });
  ks.approve(p, 'source-b', { by: 'Test Human', reason: 'fixture' });
  ks.sync(p, 'source-a', { env });
  ks.sync(p, 'source-b', { env });
  assert.throws(() => ks.unregister(p, 'source-a', { env }), codeOf('INVALID_ARGUMENT'));
  const r = ks.unregister(p, 'source-a', { by: 'Test Human', reason: 'no longer needed', env });
  assert.deepEqual(r, { id: 'source-a', removed: true, cacheRemoved: true });
  assert.equal(fs.existsSync(cacheDir(p, 'source-a')), false);
  assert.ok(fs.existsSync(ks.cache.manifestFile(cacheDir(p, 'source-b'))), 'the other source is untouched');
  assert.deepEqual(ks.list(p).map((s) => s.id), ['source-b']);
  assert.throws(() => ks.search(p, 'source-a', { terms: ['checkout'] }, { env }), codeOf('SOURCE_NOT_REGISTERED'));
});

test('an unavailable repository is reported, and the last cache keeps working and is labelled by age', () => {
  const lone = fx.makeWorkspace();
  try {
    const repo = fx.makeSourceB(lone);
    const p = fx.makeProject(lone, 'project-offline');
    const e = { [ks.cache.ENV_CACHE]: lone.cacheBase };
    ks.register(p, fx.definitionB(repo.dir), { by: 'Test Human' });
    ks.approve(p, 'source-b', { by: 'Test Human', reason: 'fixture' });
    assert.throws(() => ks.freshness(p, 'source-b', { env: e }), codeOf('CACHE_MISSING'));
    ks.sync(p, 'source-b', { env: e });
    assert.equal(ks.freshness(p, 'source-b', { env: e, remote: true }).remote.cacheIsBehind, false);
    fs.renameSync(repo.dir, `${repo.dir}-gone`);
    assert.throws(() => ks.sync(p, 'source-b', { env: e }), codeOf('SOURCE_UNAVAILABLE'));
    assert.throws(() => ks.validateAccess(p, 'source-b', { env: e }), codeOf('SOURCE_UNAVAILABLE'));
    assert.ok(ks.search(p, 'source-b', { terms: ['handbook'] }, { env: e }).count > 0, 'the cache still answers');
    const f = ks.freshness(p, 'source-b', { env: e, remote: true });
    assert.deepEqual(f.remote, { checked: true, reachable: false });
    assert.equal(f.remoteError, 'SOURCE_UNAVAILABLE');
    const later = new Date(Date.now() + 15 * 86400000);
    assert.equal(ks.freshness(p, 'source-b', { env: e, now: later }).status, 'aging');
    const muchLater = new Date(Date.now() + 60 * 86400000);
    assert.equal(ks.freshness(p, 'source-b', { env: e, now: muchLater }).status, 'stale');
    const item = ks.search(p, 'source-b', { terms: ['handbook'] }, { env: e, now: muchLater }).items[0];
    assert.equal(item.freshness.status, 'stale');
    assert.equal(item.confidence.level, 'low');
  } finally { lone.cleanup(); }
});

// ---------------------------------------------------------------------------------------------
// Retrieval, evidence, freshness
// ---------------------------------------------------------------------------------------------

test('search ranks an exact identifier first and every item carries a full citation and evidence set', () => {
  const r = ks.search(p1, 'source-a', { terms: ['/api/orders/refund'] }, { env });
  const top = r.items[0];
  assert.equal(top.document.path, 'docs/guide/checkout.md');
  assert.equal(top.section.heading, 'Refund step');
  assert.equal(top.section.lines, '14-16');
  assert.equal(top.source.commit, A.commit);
  assert.ok(top.source.commitDate && top.retrievedAt && top.section.sha256 && top.document.sha256);
  assert.equal(top.classification, 'Assumption', 'the section carries the source\'s unverified marker');
  assert.equal(top.confidence.level, 'low');
  assert.deepEqual(top.identifiers.map((i) => i.kind), ['endpoint']);
  for (const i of ks.search(p1, 'source-a', { terms: ['checkout'], top: 50 }, { env }).items) {
    assert.ok(['Documented', 'Assumption'].includes(i.classification), 'never Verified or Deployed');
    assert.ok(i.citation && i.freshness.status && i.confidence.reason);
  }
});

test('metadata filters narrow results by path, entity, identifier kind, role and document kind', () => {
  const q = (query) => ks.search(p1, 'source-a', query, { env }).items;
  assert.deepEqual([...new Set(q({ terms: ['checkout'], path: ['docs/qa/**'] }).map((i) => i.document.path))], ['docs/qa/checkout-cases.md']);
  assert.ok(q({ entity: 'checkout', top: 50 }).every((i) => i.entities.includes('checkout')));
  assert.ok(q({ identifierKind: 'work-item' }).every((i) => i.identifiers.some((x) => x.kind === 'work-item' && x.confidence === 'low')));
  assert.ok(q({ terms: ['e-402'], role: 'scenario-catalog' }).every((i) => i.document.roles.includes('scenario-catalog')));
  assert.deepEqual([...new Set(q({ terms: ['endpoint'], kind: 'generated' }).map((i) => i.document.kind))], ['generated']);
  assert.throws(() => ks.search(p1, 'source-a', {}, { env }), codeOf('INVALID_ARGUMENT'));
});

test('optional capabilities add freshness detail when present and valid', () => {
  const f = ks.freshness(p1, 'source-a', { env });
  assert.equal(f.status, 'current');
  assert.deepEqual(f.sourceCodeVersions, { core: 'abc1234def', web: '9f8e7d6' });
  assert.deepEqual(f.flaggedDocumentPaths, ['docs/guide/rules.md']);
  assert.match(f.note, /neither is evidence/);
  const flagged = ks.search(p1, 'source-a', { terms: ['wombat'] }, { env }).items[0];
  assert.equal(flagged.freshness.status, 'flagged-for-recheck');
  assert.equal(flagged.freshness.flaggedBySource, true);
  assert.equal(flagged.confidence.level, 'low');
  const caps = ks.capabilities(p1, 'source-a', { env }).supported;
  assert.equal(caps['source-commits'], 'supported');
  assert.equal(caps['drift-list'], 'supported');
  assert.equal(caps.compare, 'supported');
  assert.equal(caps.relationships, 'not-implemented');
});

test('a declared metadata file that is missing or malformed is reported, never guessed', () => {
  const p = fx.makeProject(ws, 'project-badmeta');
  approveA(p, { metadataFiles: [{ capability: 'source-commits', path: 'docs/guide/rules.md' }, { capability: 'drift-list', path: 'meta/absent.md', keyColumn: 'Page' }] });
  ks.sync(p, 'source-a', { env });
  const caps = ks.capabilities(p, 'source-a', { env }).supported;
  assert.equal(caps['source-commits'], 'invalid');
  assert.equal(caps['drift-list'], 'missing');
  const f = ks.freshness(p, 'source-a', { env });
  assert.equal(f.sourceCodeVersions, null);
  assert.equal(f.flaggedDocumentPaths, null);
});

test('context maps a project module to source entities through aliases and separates scenario suggestions', () => {
  const c = ks.context(p1, 'source-a', { module: 'orders' }, { env });
  assert.deepEqual(c.mapping, { via: 'aliases', entities: ['checkout'], names: ['checkout', 'Checkout', 'basket'] });
  assert.ok(c.documentedContext.length > 0);
  assert.ok(c.documentedContext.every((i) => !i.document.roles.includes('scenario-catalog')));
  assert.ok(c.unverifiedStatements.some((i) => i.section.heading === 'Refund step'));
  assert.ok(c.scenarioSuggestions.length > 0);
  assert.ok(c.scenarioSuggestions.every((i) => i.classification === 'Assumption' && /never an expected result/.test(i.suggestion)));
  assert.deepEqual(c.classifications.neverSetHere, ['Verified', 'Deployed']);
  assert.deepEqual(ks.context(p1, 'source-a', { feature: 'pay-basket' }, { env }).mapping.entities, ['checkout']);
  assert.equal(ks.context(p1, 'source-a', { module: 'unmapped-thing' }, { env }).mapping.via, 'keywords');
  assert.throws(() => ks.context(p1, 'source-a', {}, { env }), codeOf('INVALID_ARGUMENT'));
});

test('a source approved for some modules refuses a context request for another module', () => {
  const p = fx.makeProject(ws, 'project-scope');
  approveA(p, { scopes: { modules: ['orders'] } });
  ks.sync(p, 'source-a', { env });
  assert.ok(ks.context(p, 'source-a', { module: 'Orders' }, { env }).documentedContext.length > 0);
  assert.throws(() => ks.context(p, 'source-a', { module: 'billing' }, { env }), codeOf('SCOPE_NOT_ALLOWED'));
});

// ---------------------------------------------------------------------------------------------
// Generic reuse: the same engine on a plain Markdown repository
// ---------------------------------------------------------------------------------------------

test('a minimal Markdown-only source works with the same engine and reports what it does not support', () => {
  const p = fx.makeProject(ws, 'project-minimal');
  ks.register(p, fx.definitionB(B.dir), { by: 'Test Human' });
  ks.approve(p, 'source-b', { by: 'Test Human', reason: 'fixture' });
  const s = ks.sync(p, 'source-b', { env });
  assert.equal(s.documents, 2);
  assert.equal(s.commit, B.commit);
  assert.equal(ks.validateAccess(p, 'source-b', { env }).remoteCommit, B.commit);
  const hit = ks.search(p, 'source-b', { terms: ['reviewers'] }, { env }).items[0];
  assert.equal(hit.citation, `source-b:README.md:5-7@${B.commit.slice(0, 12)}`);
  assert.equal(hit.excerpt, 'A release needs two reviewers.');
  assert.equal(hit.classification, 'Documented');
  assert.deepEqual(hit.identifiers, []);
  const preamble = ks.search(p, 'source-b', { terms: ['joiners'] }, { env }).items[0];
  assert.equal(preamble.section.heading, '');
  assert.equal(preamble.section.lines, '1-2');
  const caps = ks.capabilities(p, 'source-b', { env }).supported;
  for (const c of ['identifiers', 'entities', 'document-roles', 'scenario-suggestions', 'unverified-markers', 'source-commits', 'drift-list']) assert.equal(caps[c], 'unsupported', c);
  const c = ks.context(p, 'source-b', { terms: ['release'] }, { env });
  assert.equal(c.scenarioSuggestions.status, 'unsupported');
  assert.equal(c.freshness.sourceCodeVersions, null);
  assert.equal(c.freshness.flaggedDocuments, null);
  for (const op of [ks.relationships, ks.impactCandidates]) assert.throws(() => op(), codeOf('CAPABILITY_UNSUPPORTED'));
  assert.throws(() => ks.compare(p, 'source-b', { env }), codeOf('NO_BASELINE'), 'one synchronized version: nothing to compare with');
});

test('the engine source holds no project-specific term', () => {
  const dir = path.join(__dirname, '..');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') || f.endsWith('.md'));
  assert.ok(files.length >= 9);
  const banned = /\b(ndc|odeysys|sheen|travelport|sabre|galileo|airline|suppliers?|pnr|reissue|refund|booking|feature-supplier|last-refresh|search-index|semantic-check)\b/i;
  for (const f of files) {
    const hit = banned.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.equal(hit, null, `${f} contains the project term "${hit && hit[0]}"`);
  }
});

// ---------------------------------------------------------------------------------------------
// Phase 2.1 regressions: ranking, excerpts, context, document freshness, sync skip, path exposure
// ---------------------------------------------------------------------------------------------

const top = (query, n = 3) => ks.search(p1, 'source-a', { ...query, top: 10 }, { env }).items.slice(0, n);

test('a short hand-written section outranks a very long generated list that mentions the same words', () => {
  const [first, second] = top({ terms: ['payment', 'declined'] });
  assert.ok(['docs/guide/checkout.md', 'docs/qa/checkout-cases.md'].includes(first.document.path), 'a short page that names the words in its heading is first');
  assert.ok(['docs/guide/checkout.md', 'docs/qa/checkout-cases.md'].includes(second.document.path));
  assert.notEqual(second.document.path, 'docs/generated/method-index.md', 'the long list is not second either');
  const all = ks.search(p1, 'source-a', { terms: ['payment', 'declined'], top: 50 }, { env }).items;
  const long = all.find((i) => i.document.path === 'docs/generated/method-index.md');
  assert.ok(long, 'the long list is still found, only ranked lower');
  assert.ok(all.indexOf(long) > all.findIndex((i) => i.document.path === 'docs/qa/checkout-cases.md'));
  assert.equal(lengthFactor(120), 1);
  assert.equal(lengthFactor(240), 0.5);
  assert.equal(lengthFactor(100000), 0.2);
});

test('an exact identifier stays the strongest signal, and hand-written wins when both documents have it', () => {
  const both = top({ terms: ['/api/orders/pay'] });
  assert.equal(both[0].document.path, 'docs/guide/checkout.md', 'hand-written before generated');
  assert.ok(both.every((i) => i.match.why.some((w) => w.startsWith('identifier'))), 'the exact matches fill the top');
  // An identifier that exists only in the long generated list is still the first result.
  const only = top({ terms: ['/api/orders/audit'] });
  assert.equal(only[0].document.path, 'docs/generated/method-index.md');
  assert.ok(only[0].match.score >= 10);
  // Text that merely mentions other words never outranks the exact identifier.
  const mixed = top({ terms: ['/api/orders/refund', 'checkout'] });
  assert.equal(mixed[0].section.heading, 'Refund step');
});

test('ranking is deterministic and ties are broken the same way every time', () => {
  const run = () => ks.search(p1, 'source-a', { terms: ['checkout'], top: 50 }, { env }).items.map((i) => i.citation + ' ' + i.match.score);
  const a = run();
  assert.deepEqual(run(), a);
  assert.deepEqual(run(), a);
  const p = fx.makeProject(ws, 'project-rank-twin');
  approveA(p);
  ks.sync(p, 'source-a', { env });
  assert.deepEqual(ks.search(p, 'source-a', { terms: ['checkout'], top: 50 }, { env }).items.map((i) => i.citation + ' ' + i.match.score), a, 'another project, same source: same order');
});

test('an excerpt is centred on the matched term, stays within the limit, and keeps the section citation', () => {
  const item = top({ terms: ['zebracode'] })[0];
  assert.equal(item.document.path, 'docs/guide/long.md');
  assert.match(item.excerpt, /zebracode setting controls/);
  assert.ok(item.excerpt.startsWith('…') && item.excerpt.endsWith('…'));
  assert.ok(item.excerpt.length <= 300);
  assert.equal(item.centred, true);
  assert.equal(item.section.lines, '1-7', 'the citation is still the whole section');
  const lines = fs.readFileSync(path.join(A.dir, 'docs/guide/long.md'), 'utf8').split('\n');
  assert.match(lines[item.match.line - 1], /zebracode/, 'match.line points at the line that holds the term');
  // A term near the start is not shifted.
  const start = top({ terms: ['wombat'] })[0];
  assert.equal(start.centred, undefined);
  assert.match(start.excerpt, /^A basket holds/);
  // Centring never carries a secret into the excerpt: the secret sits just before the matched term.
  const secret = top({ terms: ['yakcode'] })[0];
  assert.equal(secret.document.path, 'docs/guide/long-secret.md');
  assert.equal(secret.excerpt, null);
  assert.deepEqual(secret.excerptWithheld, { reason: 'sensitive-content', kinds: ['credential'] });
  assert.equal(JSON.stringify(secret).includes(fx.SECRET_VALUE), false);
  assert.ok(safeExcerpt('## H\n\n' + 'x '.repeat(400) + 'needle ' + 'y '.repeat(400), 50, ['needle']).excerpt.length <= 50);
});

test('context puts documents about the entity above pages that only mention it', () => {
  const c = ks.context(p1, 'source-a', { module: 'orders' }, { env });
  const paths = c.documentedContext.map((i) => i.document.path);
  assert.ok(['docs/guide/checkout.md', 'docs/guide/rules.md'].includes(paths[0]), 'a document titled for the entity is first');
  const router = paths.indexOf('docs/guide/index.md');
  assert.ok(router === -1 || router > paths.indexOf('docs/guide/rules.md'), 'the router page is below the rules page');
  assert.ok(paths.indexOf('docs/generated/method-index.md') === -1 || paths.indexOf('docs/generated/method-index.md') > 2, 'the long generated list is not near the top');
  assert.ok(c.documentedContext[0].match.why.some((w) => /^(title|heading|tagged)/.test(w)));
  assert.ok(c.scenarioSuggestions.every((i) => i.document.roles.includes('scenario-catalog')));
});

test('document freshness is separate from repository freshness and is never guessed', () => {
  const one = (term) => top({ terms: [term] })[0];
  const old = one('numbat');
  assert.equal(old.freshness.repository.status, 'current');
  assert.equal(old.freshness.document.status, 'stale');
  assert.equal(old.freshness.document.declaredDate, '2020-01-15');
  assert.equal(old.freshness.status, 'stale', 'a recent repository commit does not make an old document current');
  assert.equal(old.confidence.level, 'low');

  const fresh = one('platypus');
  assert.equal(fresh.freshness.document.status, 'current');
  assert.equal(fresh.freshness.status, 'current');
  assert.equal(fresh.confidence.level, 'medium');

  const undated = one('operator');
  assert.equal(undated.freshness.document.status, 'unknown');
  assert.equal(undated.freshness.document.declaredDate, null);
  assert.equal(undated.freshness.status, 'document-date-unknown', 'not reported as current');
  assert.equal(undated.confidence.level, 'medium');
  assert.match(undated.confidence.reason, /no reliable date/);

  const future = top({ terms: ['/api/orders/refund'] })[0];
  assert.equal(future.document.declaredDate, '2031-03-02');
  assert.equal(future.freshness.document.status, 'unknown', 'a date later than the repository commit is not used');
  assert.match(future.freshness.document.basis, /not usable/);

  const f = ks.freshness(p1, 'source-a', { env });
  assert.equal(f.scope, 'repository');
  assert.equal(f.status, 'current');
  assert.equal(f.documents.stale, 1);
  assert.equal(f.documents.current, 1);
  assert.equal(f.documents.current + f.documents.aging + f.documents.stale + f.documents.unknown, 12);
  // Later on, the fresh page ages with the policy while the repository date is what it is.
  const later = new Date(Date.now() + 15 * 86400000);
  assert.equal(ks.search(p1, 'source-a', { terms: ['platypus'] }, { env, now: later }).items[0].freshness.document.status, 'aging');
});

test('a second sync downloads nothing when the remote head and the approved definition are unchanged', () => {
  const lone = fx.makeWorkspace();
  try {
    const repo = fx.makeSourceB(lone);
    const p = fx.makeProject(lone, 'project-skip');
    const e = { [ks.cache.ENV_CACHE]: lone.cacheBase };
    const calls = [];
    const counting = (cmd, args, opts) => { calls.push(args.find((a) => READ_ONLY_COMMANDS.includes(a))); return execFileSync(cmd, args, opts); };
    const clones = () => calls.filter((c) => c === 'clone').length;
    ks.register(p, fx.definitionB(repo.dir), { by: 'Test Human' });
    ks.approve(p, 'source-b', { by: 'Test Human', reason: 'fixture' });

    const first = ks.sync(p, 'source-b', { env: e, execFileSync: counting });
    assert.equal(first.downloaded, true);
    assert.equal(clones(), 1);
    const second = ks.sync(p, 'source-b', { env: e, execFileSync: counting });
    assert.equal(second.downloaded, false);
    assert.equal(second.changed, false);
    assert.equal(second.commit, first.commit);
    assert.equal(clones(), 1, 'no second clone');
    assert.ok(calls.includes('ls-remote'), 'the remote head was still checked');

    assert.equal(ks.sync(p, 'source-b', { env: e, execFileSync: counting, force: true }).downloaded, true);
    assert.equal(clones(), 2);

    // A damaged cache is never reused: a missing document forces a real download.
    const dir = ks.cache.sourceDirOf(ks.cache.resolveCacheBase({ env: e, roots: p }), p.dataRoot, 'source-b');
    fs.rmSync(path.join(ks.cache.docsDir(dir), 'README.md'));
    assert.equal(ks.sync(p, 'source-b', { env: e, execFileSync: counting }).downloaded, true);
    assert.equal(clones(), 3);

    // A new commit in the source is downloaded.
    fx.write(repo.dir, 'notes/new.md', '# New note\n\nKoala.\n');
    const head = fx.commitAll(repo.dir, 'more');
    const changed = ks.sync(p, 'source-b', { env: e, execFileSync: counting });
    assert.equal(changed.downloaded, true);
    assert.equal(changed.changed, true);
    assert.equal(changed.commit, head);
    assert.equal(clones(), 4);

    // A changed definition, once approved again, is never served from the old cache.
    ks.register(p, { ...fx.definitionB(repo.dir), exclude: ['notes/**'] }, { by: 'Test Human' });
    assert.throws(() => ks.sync(p, 'source-b', { env: e, execFileSync: counting }), codeOf('SOURCE_NOT_APPROVED'));
    ks.approve(p, 'source-b', { by: 'Test Human', reason: 'narrowed' });
    const narrowed = ks.sync(p, 'source-b', { env: e, execFileSync: counting });
    assert.equal(narrowed.downloaded, true);
    assert.equal(narrowed.documents, 1);
    assert.equal(clones(), 5);

    // With the remote gone, sync reports it instead of pretending the cache is confirmed.
    fs.renameSync(repo.dir, repo.dir + '-gone');
    assert.throws(() => ks.sync(p, 'source-b', { env: e, execFileSync: counting }), codeOf('SOURCE_UNAVAILABLE'));
  } finally { lone.cleanup(); }
});

test('a path the definition excludes never appears in freshness, capabilities, search or context output', () => {
  const f = ks.freshness(p1, 'source-a', { env });
  assert.deepEqual(f.flaggedDocumentPaths, ['docs/guide/rules.md'], 'only an approved document is named');
  assert.equal(f.flaggedDocuments, 1);
  assert.equal(f.flaggedOutsideApprovedScope, 2, 'the others are counted, not named');
  // `list` echoes the definition's own exclude patterns (the human wrote them); nothing else may name an excluded file.
  const everything = JSON.stringify([f, ks.capabilities(p1, 'source-a', { env }), ks.search(p1, 'source-a', { terms: ['checkout'], top: 50 }, { env }),
    ks.context(p1, 'source-a', { module: 'orders', top: 25 }, { env })]);
  for (const hidden of ['docs/private', 'private/internal', 'internal/creds', 'internal.md', 'creds.md']) assert.equal(everything.includes(hidden), false, hidden);
  assert.equal(JSON.stringify(ks.list(p1)).includes('internal.md'), false);
  assert.equal(ks.capabilities(p1, 'source-a', { env }).supported['drift-list'], 'supported', 'the approved capability still works');
  assert.equal(top({ terms: ['wombat'] })[0].freshness.flaggedBySource, true);
  // Errors do not name them either.
  for (const rel of ['../../docs/private/internal.md', 'docs/private/internal.md']) {
    try { ks.cache.readDocument(cacheDir(p1, 'source-a'), rel); assert.fail('must throw'); } catch (err) { assert.equal(/private|internal/.test(String(err.message)), false); }
  }
});

test('these changes did not alter what a human approved: the definition fingerprint is stable', () => {
  const d = normalizeDefinition({ id: 'pinned-source', repoUrl: 'https://example.invalid/org/repo', branch: 'main', include: ['docs/**/*.md'] });
  assert.deepEqual(Object.keys(d.policy), ['sync', 'warnAfterDays', 'staleAfterDays', 'maxExcerptChars', 'maxCacheMb']);
  assert.equal(ks.registry.fingerprintOf(d), '4485a2f45c61d7b6a08a439a38212b1289c630d688be120f862cd2fbe26a69c2');
});

// ---------------------------------------------------------------------------------------------
// Index and CLI
// ---------------------------------------------------------------------------------------------

test('the index is deterministic and ignores headings inside code blocks', () => {
  const p = fx.makeProject(ws, 'project-determinism');
  approveA(p);
  ks.sync(p, 'source-a', { env });
  const file = ks.cache.indexFile(cacheDir(p, 'source-a'));
  const first = fs.readFileSync(file, 'utf8');
  ks.sync(p, 'source-a', { env });
  assert.equal(fs.readFileSync(file, 'utf8'), first);
  assert.equal(first, fs.readFileSync(ks.cache.indexFile(cacheDir(p1, 'source-a')), 'utf8'), 'two projects, same source and definition, same index');

  const def = normalizeDefinition(fx.definitionA(A.dir));
  const doc = indexDocument('docs/guide/checkout.md', fs.readFileSync(path.join(A.dir, 'docs/guide/checkout.md'), 'utf8'), def);
  assert.deepEqual(doc.sections.map((s) => [s.heading, s.level, s.start, s.end]), [['Checkout flow', 1, 1, 4], ['Payment step', 2, 5, 13], ['Refund step', 2, 14, 16]]);
  assert.equal(doc.title, 'Checkout flow');
  assert.equal(doc.kind, 'authored');
  assert.equal(doc.declaredDate, '2031-03-02');
  assert.deepEqual(doc.declaredRefs, ['abc1234def']);
  assert.deepEqual(doc.sections[1].identifiers.map((i) => `${i.kind}:${i.value}`), ['endpoint:/api/orders/pay', 'error-code:E-402', 'work-item:WI-1001']);
  assert.equal(doc.sections[2].inferred, true);
  assert.equal(doc.sections[1].inferred, undefined);
});

test('the CLI follows the platform exit-code convention and offers no way to point at another project', () => {
  const cli = path.join(__dirname, '..', 'cli.js');
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: path.join(__dirname, '..', '..', '..', '..') });
  assert.equal(run().status, 0);
  assert.equal(run('no-such-command').status, 1);
  for (const cmd of ['relationships', 'impact-candidates']) {
    const r = run(cmd);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /^CAPABILITY_UNSUPPORTED: /);
  }
  const missing = run('search', 'anything');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^INVALID_ARGUMENT: /);
  const src = fs.readFileSync(cli, 'utf8');
  assert.equal(/--data-root|--runs-dir|--cache-dir/.test(src), false);
});

// ---------------------------------------------------------------------------------------------
// Phase 3.2: F4 numeric false positives, F6 unverified-marker variants
// ---------------------------------------------------------------------------------------------

const { sensitiveKinds, isTimestamp14, passesLuhn } = require('../evidence');

test('F4: technical identifiers are no longer mistaken for phone or card numbers', () => {
  for (const s of ['installed `20261026222047` on the day', 'migration `V20260916165840`', 'file V20261021104727__58108_auto_reissue.sql',
    'versions 20260822210027, 20260916165840 and 20261021105122', 'class Foo123456789Bar']) {
    assert.deepEqual(sensitiveKinds(s), [], s);
  }
});

test('F4: real personal and secret values are still detected, and an undecidable number stays withheld', () => {
  const cases = [
    ['call +20 100 123 4567', 'phone'], ['phone 01001234567', 'phone'], ['tel: (02) 2345-6789', 'phone'],
    ['card 4111 1111 1111 1111', 'card-number'], ['card 4111111111111111', 'card-number'], ['ticket 0651234567890', 'card-number'],
    ['key AKIA1234567890ABCDEF', 'aws-key'], [`token=${fx.SECRET_VALUE}`, 'credential'], ['mail owner.person@example.invalid', 'email'],
    ['commit (`4005259664`) on the branch', 'phone'], // an all-digit commit hash cannot be told apart from a phone number
    ['id 20261399999999', 'card-number'], // not a real date and time, so not provably a version
    ['V20260916165840 and also 01001234567', 'phone'], // one technical, one real: the real one wins
    ['V20260916165840 then password=hunter2x', 'credential'],
  ];
  for (const [s, kind] of cases) assert.ok(sensitiveKinds(s).includes(kind), `${s} → ${kind}`);
  // A valid timestamp that happens to pass the card checksum is still treated as a possible card number.
  let luhnTimestamp = null;
  for (let sec = 0; sec < 60 && !luhnTimestamp; sec += 1) { const s = `202610262220${String(sec).padStart(2, '0')}`; if (passesLuhn(s)) luhnTimestamp = s; }
  assert.ok(luhnTimestamp && isTimestamp14(luhnTimestamp));
  assert.ok(sensitiveKinds(`version ${luhnTimestamp}`).includes('card-number'));
  assert.equal(isTimestamp14('20261399999999'), false);
  assert.equal(isTimestamp14('20261026222047'), true);
});

test('F4: a section whose only numbers are versions is no longer withheld, and the scan still covers the rest', () => {
  const text = '## Versions\n\nThe migration `V20260916165840` and the version `20261026222047` were installed together.';
  assert.equal(safeExcerpt(text, 300).excerpt, 'The migration `V20260916165840` and the version `20261026222047` were installed together.');
  assert.equal(safeExcerpt(`${text} Ask 01001234567 for access.`, 300).excerpt, null);
});

test('F6: marker matching is literal and configurable — a prefix marker covers every variant, and a marked section is never Documented', () => {
  const doc = '# Notes\n\n## A\n\nPlain fact.\n\n## B\n\nRows read in October [inferred still true].\n\n## C\n\nA guess [inferred: from the table name].\n\n## D\n\nAnother [inferred] row.\n\n## E\n\nMarked (inferred) here.\n';
  const marks = (inferred) => indexDocument('docs/n.md', doc, normalizeDefinition(fx.definitionA(A.dir, { markers: { inferred, generated: [] } }))).sections.filter((s) => s.inferred).map((s) => s.heading);
  assert.deepEqual(marks(['[inferred]']), ['D'], 'an exact marker misses the variants — the engine never guesses');
  assert.deepEqual(marks(['[inferred', '(inferred)']), ['B', 'C', 'D', 'E']);
  // Through the full item builder: a marked section is an Assumption with low confidence, never Documented.
  const def = normalizeDefinition(fx.definitionA(A.dir, { markers: { inferred: ['[inferred', '(inferred)'], generated: [] } }));
  const indexed = indexDocument('docs/n.md', doc, def);
  const lines = doc.split('\n');
  for (const s of indexed.sections) {
    const item = require('../evidence').buildItem({ definition: def, manifest: { commit: 'a'.repeat(40), commitDate: new Date().toISOString() }, doc: indexed, section: s, sectionText: lines.slice(s.start - 1, s.end).join('\n'), freshness: { status: 'current' }, retrievedAt: new Date().toISOString() });
    assert.equal(item.classification, s.inferred ? 'Assumption' : 'Documented', s.heading);
    if (s.inferred) assert.equal(item.confidence.level, 'low');
  }
});
