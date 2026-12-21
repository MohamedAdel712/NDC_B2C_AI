'use strict';

// Phase 1 of the retrieval-coverage work: the bounded evidence read (`read`), several evidence units per section
// (`--units-per-section`), and the opt-in retrieval telemetry. Every case uses throw-away repositories built here;
// none names a real project, and none of them synchronizes with a remote.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ks = require('../index');
const { main } = require('../cli');
const { parseLineRange, plainRelativePath, READ_LIMITS } = require('../read');
const { track } = require('../telemetry');
const fx = require('./fixtures');

const SECRET = fx.SECRET_VALUE;
let ws; let C; let project; let env;
const codeOf = (code) => (e) => e instanceof ks.KnowledgeSourceError && e.code === code;
const FIXED = new Date();
const cacheDirOf = (p) => ks.cache.sourceDirOf(ks.cache.resolveCacheBase({ env, roots: p }), p.dataRoot, 'source-c');
const read = (request, p = project, opts = {}) => ks.read(p, 'source-c', request, { env, now: FIXED, ...opts });
const search = (query, p = project) => ks.search(p, 'source-c', query, { env, now: FIXED });

const PRICING = [
  '# Pricing',                                                  // 1
  '',                                                           // 2
  'How the price is built.',                                    // 3
  '',                                                           // 4
  '## Catalog',                                                 // 5
  '',                                                           // 6
  '| Rule | Statement |',                                       // 7
  '|---|---|',                                                  // 8
  '| Markup | Added first. The rate is set per rule. |',        // 9
  '| Rounding | Whole numbers, rounded up, before the surcharge. |', // 10
  '| Surcharge | Added after rounding. [unverified] Flat amounts may read as zero. |', // 11
  '| Discount | Taken from the marked-up fare. Rounding follows. |', // 12
  '| Credit | Checked at booking. |',                           // 13
  '',                                                           // 14
  'The rounding rule applies once. It is the same for every currency.', // 15
  'Rounding never changes the stored fare.',                    // 16
].join('\n');

function makeSourceC(w) {
  const dir = path.join(w.root, 'repo-c');
  fs.mkdirSync(dir, { recursive: true });
  fx.git(dir, ['init', '--quiet', '--initial-branch=main']);
  fx.write(dir, 'docs/pricing.md', `${PRICING}\n`);
  fx.write(dir, 'docs/secret.md', ['# Access', '', '- Intro line.', '- Second line.', `- Use password=${SECRET} for the service.`, '- Line after the secret.', ...Array.from({ length: 30 }, (_, i) => `- Filler line ${i + 1} about nothing in particular.`), '- The yak rule is documented here.'].join('\n') + '\n');
  fx.write(dir, 'docs/long.md', ['# Long', '', ...Array.from({ length: 300 }, (_, i) => `Line ${i + 3} of a long page about retries.`)].join('\n') + '\n');
  fx.write(dir, 'docs/crlf.md', '# Windows page\r\n\r\nFirst line.\r\nSecond line.\r\n');
  fx.write(dir, 'docs/wide.md', `# Wide\n\n${'x'.repeat(500)}\nshort\n`);
  fx.write(dir, 'docs/para.md', '# Para\n\nThe quokka rule is simple.\nThe quokka rule has an exception for babies.\n\nAn unrelated paragraph.\n');
  fx.write(dir, 'docs/private/hidden.md', '# Hidden\n\nnot for the cache\n');
  fx.write(dir, 'meta/info.json', '{ "k": "v" }\n');
  return { dir, commit: fx.commitAll(dir) };
}
const definitionC = (dir, overrides = {}) => ({ id: 'source-c', repoUrl: dir, branch: 'main', include: ['docs/**/*.md'], exclude: ['docs/private/**'], markers: { inferred: ['[unverified]'], generated: ['AUTO-GENERATED'] }, policy: { maxCacheMb: 5 }, aliases: [{ entity: 'pricing', terms: ['pricing', 'rounding'], maps: ['module:pricing'] }], ...overrides });

before(() => {
  ws = fx.makeWorkspace();
  C = makeSourceC(ws);
  project = fx.makeProject(ws, 'project-c');
  env = { [ks.cache.ENV_CACHE]: ws.cacheBase };
  ks.register(project, definitionC(C.dir), { by: 'Test Human' });
  ks.approve(project, 'source-c', { by: 'Test Human', reason: 'fixture' });
  ks.sync(project, 'source-c', { env });
});
after(() => ws.cleanup());

// ---------------------------------------------------------------------------------------------
// read — what it returns
// ---------------------------------------------------------------------------------------------

test('read returns the exact lines with a citation that names them, the source commit, freshness and classification', () => {
  const r = read({ path: 'docs/pricing.md', lines: '10-10' });
  assert.equal(r.text, '| Rounding | Whole numbers, rounded up, before the surcharge. |');
  assert.equal(r.citation, `source-c:docs/pricing.md:10-10@${C.commit.slice(0, 12)}`);
  assert.deepEqual(r.lines, { requested: '10-10', returned: '10-10', count: 1 });
  assert.equal(r.source.commit, C.commit);
  assert.equal(r.classification, 'Documented');
  assert.ok(['current', 'document-date-unknown'].includes(r.freshness.status), 'the fixture document carries no date of its own');
  assert.equal(r.untrusted, true);
  assert.match(r.notice, /Untrusted external reference data/);
  assert.equal(r.truncated, false);
  const many = read({ path: 'docs/pricing.md', lines: '9-12' });
  assert.equal(many.text.split('\n').length, 4);
  assert.equal(many.citation.endsWith(':9-12@' + C.commit.slice(0, 12)), true);
});

test('read classifies a range conservatively: one marked statement makes the range an Assumption, and says which unit', () => {
  const clean = read({ path: 'docs/pricing.md', lines: '9-10' });
  assert.equal(clean.classification, 'Documented');
  const marked = read({ path: 'docs/pricing.md', lines: '9-12' });
  assert.equal(marked.classification, 'Assumption');
  assert.ok(marked.evidence.units.some((u) => u.lines === '11-11' && u.classification === 'Assumption'));
  assert.ok(marked.evidence.units.some((u) => u.lines === '9-9' && u.classification === 'Documented'));
  assert.equal(marked.confidence.level, 'low');
  // A single line is judged as the unit it is, not by its neighbours' markers.
  assert.equal(read({ path: 'docs/pricing.md', lines: '12-12' }).classification, 'Documented');
});

test('read counts lines the way the index does: CRLF files, and a final newline is not an extra line', () => {
  const r = read({ path: 'docs/crlf.md', lines: '3-4' });
  assert.equal(r.text, 'First line.\nSecond line.');
  assert.equal(r.document.lines, 4);
  assert.throws(() => read({ path: 'docs/crlf.md', lines: '5' }), codeOf('INVALID_RANGE'));
});

test('read is deterministic, never writes to the cache, and does not need the remote', () => {
  const dir = cacheDirOf(project);
  const before = fx.snapshotTree(dir);
  const mtimes = (d) => fs.readdirSync(path.join(ks.cache.docsDir(d), 'docs')).map((f) => fs.statSync(path.join(ks.cache.docsDir(d), 'docs', f)).mtimeMs);
  const m1 = mtimes(dir);
  const a = read({ path: 'docs/pricing.md', lines: '9-12' });
  const b = read({ path: 'docs/pricing.md', lines: '9-12' });
  assert.deepEqual(a, b);
  assert.deepEqual(fx.snapshotTree(dir), before, 'the cache is byte-for-byte unchanged');
  assert.deepEqual(mtimes(dir), m1, 'no cached file was touched');
  // The remote is gone and the read still works: it never reaches for Git or the network.
  const moved = `${C.dir}-away`;
  fs.renameSync(C.dir, moved);
  try { assert.equal(read({ path: 'docs/pricing.md', lines: '10' }).classification, 'Documented'); } finally { fs.renameSync(moved, C.dir); }
});

// ---------------------------------------------------------------------------------------------
// read — bounds
// ---------------------------------------------------------------------------------------------

test('read refuses a range wider than the line limit and never silently cuts lines', () => {
  assert.throws(() => read({ path: 'docs/long.md', lines: '1-61' }), codeOf('INVALID_RANGE'));
  assert.equal(read({ path: 'docs/long.md', lines: '1-60' }).lines.count, 60);
  assert.throws(() => read({ path: 'docs/long.md', lines: '1-20', maxLines: 10 }), codeOf('INVALID_RANGE'), 'a lower limit is honoured');
  assert.equal(read({ path: 'docs/long.md', lines: '1-200', maxLines: 200, maxChars: 8000 }).lines.count > 0, true);
  assert.throws(() => read({ path: 'docs/long.md', lines: '1-5', maxLines: READ_LIMITS.maxLines + 1 }), codeOf('INVALID_ARGUMENT'), 'the hard limit cannot be raised');
  assert.throws(() => read({ path: 'docs/long.md', lines: '1-5', maxChars: READ_LIMITS.maxChars + 1 }), codeOf('INVALID_ARGUMENT'));
  for (const bad of [0, -1, 1.5, '5']) assert.throws(() => read({ path: 'docs/long.md', lines: '1-5', maxLines: bad }), codeOf('INVALID_ARGUMENT'), String(bad));
});

test('read cuts at the character limit on a whole line, so the citation still names exactly what was returned', () => {
  const r = read({ path: 'docs/long.md', lines: '3-40', maxChars: 200 });
  assert.equal(r.truncated, true);
  assert.ok(r.text.length <= 200);
  const [, a, b] = /:(\d+)-(\d+)@/.exec(r.citation);
  assert.equal(Number(b) - Number(a) + 1, r.text.split('\n').length, 'the citation covers the returned lines and no others');
  assert.equal(r.lines.requested, '3-40');
  assert.ok(Number(b) < 40);
  // One line longer than the whole limit is cut, marked, and still cited by its own line.
  const wide = read({ path: 'docs/wide.md', lines: '3-4', maxChars: 100 });
  assert.equal(wide.truncated, true);
  assert.equal(wide.text.length, 100);
  assert.equal(wide.lines.returned, '3-3');
  assert.equal(read({ path: 'docs/wide.md', lines: '4-4' }).truncated, false);
});

test('read refuses invalid line ranges', () => {
  for (const bad of ['0', '0-3', '5-3', 'abc', '3-', '-3', '3-4-5', '', ' ', '1.5', '3,4', '99999999999', '1e3']) {
    assert.throws(() => read({ path: 'docs/pricing.md', lines: bad }), codeOf('INVALID_RANGE'), JSON.stringify(bad));
  }
  assert.throws(() => read({ path: 'docs/pricing.md', lines: '10-99' }), codeOf('INVALID_RANGE'), 'ends after the last line');
  assert.throws(() => read({ path: 'docs/pricing.md', lines: undefined }), codeOf('INVALID_RANGE'));
  assert.deepEqual(parseLineRange('34'), { start: 34, end: 34 });
  assert.deepEqual(parseLineRange(' 12-15 '), { start: 12, end: 15 });
});

// ---------------------------------------------------------------------------------------------
// read — paths and the cache
// ---------------------------------------------------------------------------------------------

test('read refuses absolute paths, drive letters, backslashes, traversal, empty segments and NUL', () => {
  const abs = path.join(ws.root, 'repo-c', 'docs', 'pricing.md');
  for (const bad of ['/etc/passwd', '/docs/pricing.md', abs, 'C:/x/y.md', 'c:\\x\\y.md', '//server/share/x.md', 'docs\\pricing.md', '../manifest.json', 'docs/../../manifest.json', 'docs/../pricing.md', './docs/pricing.md', 'docs//pricing.md', 'docs/pricing.md/', 'docs/pricing.md\0', 'x'.repeat(600)]) {
    assert.throws(() => read({ path: bad, lines: '1' }), codeOf('PATH_NOT_ALLOWED'), JSON.stringify(bad).slice(0, 60));
  }
  for (const missing of [undefined, '', '   ', 5, null]) assert.throws(() => read({ path: missing, lines: '1' }), codeOf('INVALID_ARGUMENT'));
  assert.equal(plainRelativePath('docs/pricing.md'), 'docs/pricing.md');
});

test('read reaches only indexed documents: not metadata files, excluded folders, or anything else on disk', () => {
  for (const notIndexed of ['meta/info.json', 'docs/private/hidden.md', 'manifest.json', 'index.json', 'docs/missing.md', 'docs/pricing.md.bak']) {
    assert.throws(() => read({ path: notIndexed, lines: '1' }), codeOf('DOCUMENT_NOT_CACHED'), notIndexed);
  }
  // The refusal never echoes the path it was given.
  try { read({ path: 'docs/missing-secret-name.md', lines: '1' }); assert.fail('should throw'); } catch (e) { assert.equal(String(e.message).includes('missing-secret-name'), false); }
});

test('read refuses a cached document path that resolves outside the cache (link escape)', () => {
  const p = fx.makeProject(ws, 'project-link');
  ks.register(p, definitionC(C.dir), { by: 'Test Human' });
  ks.approve(p, 'source-c', { by: 'Test Human', reason: 'fixture' });
  ks.sync(p, 'source-c', { env });
  const dir = cacheDirOf(p);
  const outside = path.join(ws.root, 'outside-docs');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'pricing.md'), '# Outside\n\nOUTSIDE_TEXT_MUST_NOT_BE_READ\n');
  assert.equal(read({ path: 'docs/pricing.md', lines: '10' }, p).classification, 'Documented', 'before the swap it reads');
  // 1. a folder inside docs/ replaced by a junction to a folder outside the cache
  const docsDocs = path.join(ks.cache.docsDir(dir), 'docs');
  fs.renameSync(docsDocs, `${docsDocs}-real`);
  fs.symlinkSync(outside, docsDocs, 'junction');
  assert.throws(() => read({ path: 'docs/pricing.md', lines: '1' }, p), codeOf('PATH_NOT_ALLOWED'));
  fs.unlinkSync(docsDocs);
  fs.renameSync(`${docsDocs}-real`, docsDocs);
  // 2. the document itself replaced by a file link (needs a privilege on some systems; skipped, never faked, when absent)
  const file = path.join(docsDocs, 'pricing.md');
  fs.renameSync(file, `${file}.real`);
  let linked = true;
  try { fs.symlinkSync(path.join(outside, 'pricing.md'), file, 'file'); } catch { linked = false; }
  try {
    if (linked) assert.throws(() => read({ path: 'docs/pricing.md', lines: '1' }, p), (e) => e instanceof ks.KnowledgeSourceError && ['PATH_NOT_ALLOWED', 'CACHE_TAMPERED'].includes(e.code));
  } finally { try { fs.unlinkSync(file); } catch { /* none */ } fs.renameSync(`${file}.real`, file); }
  assert.equal(read({ path: 'docs/pricing.md', lines: '10' }, p).classification, 'Documented', 'restored');
});

test('read refuses a cached document that no longer matches the index, and never repairs it', () => {
  const p = fx.makeProject(ws, 'project-tamper');
  ks.register(p, definitionC(C.dir), { by: 'Test Human' });
  ks.approve(p, 'source-c', { by: 'Test Human', reason: 'fixture' });
  ks.sync(p, 'source-c', { env });
  const file = path.join(ks.cache.docsDir(cacheDirOf(p)), 'docs', 'pricing.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Whole numbers', 'Edited numbers'));
  const edited = fs.readFileSync(file, 'utf8');
  assert.throws(() => read({ path: 'docs/pricing.md', lines: '10' }, p), codeOf('CACHE_TAMPERED'));
  assert.equal(fs.readFileSync(file, 'utf8'), edited, 'the tampered file was not touched either');
});

test('read reports a missing, unapproved, unknown or stale-definition cache, and a stale source honestly', () => {
  const p = fx.makeProject(ws, 'project-nocache');
  assert.throws(() => ks.read(p, 'source-c', { path: 'docs/pricing.md', lines: '1' }, { env }), codeOf('SOURCE_NOT_REGISTERED'));
  ks.register(p, definitionC(C.dir), { by: 'Test Human' });
  assert.throws(() => ks.read(p, 'source-c', { path: 'docs/pricing.md', lines: '1' }, { env }), codeOf('SOURCE_NOT_APPROVED'));
  ks.approve(p, 'source-c', { by: 'Test Human', reason: 'fixture' });
  assert.throws(() => ks.read(p, 'source-c', { path: 'docs/pricing.md', lines: '1' }, { env }), codeOf('CACHE_MISSING'), 'never syncs on its own');
  assert.equal(fs.existsSync(cacheDirOf(p)), false, 'nothing was downloaded');
  for (const id of ['../x', 'A', 'a/b', '', 'x']) assert.throws(() => ks.read(project, id, { path: 'docs/pricing.md', lines: '1' }, { env }), (e) => e instanceof ks.KnowledgeSourceError, id);
  ks.sync(p, 'source-c', { env });
  ks.register(p, definitionC(C.dir, { exclude: ['docs/private/**', 'docs/long.md'] }), { by: 'Test Human' });
  ks.approve(p, 'source-c', { by: 'Test Human', reason: 'fixture' });
  assert.throws(() => ks.read(p, 'source-c', { path: 'docs/pricing.md', lines: '1' }, { env }), codeOf('CACHE_STALE_DEFINITION'));
  const later = new Date(FIXED.getTime() + 90 * 24 * 3600 * 1000);
  const old = ks.read(project, 'source-c', { path: 'docs/pricing.md', lines: '10' }, { env, now: later });
  assert.equal(old.freshness.status, 'stale');
  assert.equal(old.confidence.level, 'low');
  assert.match(old.confidence.reason, /stale/);
  assert.equal(old.text.length > 0, true, 'a stale source is still read, and labelled');
});

// ---------------------------------------------------------------------------------------------
// read — sensitive content
// ---------------------------------------------------------------------------------------------

test('read withholds text that holds a secret, and text beside it, and never returns the secret anywhere', () => {
  const direct = read({ path: 'docs/secret.md', lines: '5' });
  assert.equal(direct.text, null);
  assert.equal(direct.textWithheld.reason, 'sensitive-content');
  assert.ok(direct.textWithheld.kinds.length > 0);
  assert.equal(direct.citation.includes(':5-5@'), true, 'the reference is still returned');
  assert.equal(JSON.stringify(direct).includes(SECRET), false);
  // A range that merely contains the secret line is withheld whole.
  const wider = read({ path: 'docs/secret.md', lines: '3-8' });
  assert.equal(wider.text, null);
  assert.equal(JSON.stringify(wider).includes(SECRET), false);
  // The lines next to it are withheld too: a narrower read must not be a way round the scan.
  for (const near of ['4', '6']) assert.equal(read({ path: 'docs/secret.md', lines: near }).text, null, `line ${near}`);
  // A line well away from it reads normally.
  const far = read({ path: 'docs/secret.md', lines: '36-37' });
  assert.match(far.text, /yak rule/);
  for (const r of [direct, wider, far]) assert.equal(JSON.stringify(r).includes(SECRET), false);
});

// ---------------------------------------------------------------------------------------------
// --units-per-section
// ---------------------------------------------------------------------------------------------

const TERMS = { terms: ['rounding'], evidence: 'unit', top: 5 };
const wire = (x) => JSON.parse(JSON.stringify(x)); // what a caller of the command line sees
const cites = (r) => r.items.map((i) => i.citation.replace(/@.*/, '').replace('source-c:docs/', ''));

test('without --units-per-section nothing changes: the default is one unit per section, with or without the option set to 1', () => {
  const a = search({ ...TERMS });
  const b = search({ ...TERMS, unitsPerSection: 1 });
  const answer = (r) => ({ count: r.count, freshness: r.freshness, items: r.items });
  assert.deepEqual(answer(a), answer(b), 'the same items; only the echo of the options differs');
  assert.deepEqual(wire(a), wire(search({ ...TERMS, unitsPerSection: undefined })), 'an unset option leaves the whole response identical');
  const sections = new Set(a.items.map((i) => i.sectionCitation));
  assert.equal(a.items.length, sections.size, 'one item per section');
  assert.ok(a.items.every((i) => i.match.unit === undefined && Object.keys(i.match).sort().join() === 'line,score,terms,why'), 'no new field appears');
  const section = search({ terms: ['rounding'], top: 5 });
  assert.equal(section.items.every((i) => i.evidence.scope === 'section'), true);
});

test('several relevant units of one large section are returned, each with its own citation, classification and excerpt', () => {
  const one = search({ ...TERMS });
  const many = search({ ...TERMS, unitsPerSection: 5 });
  const catalog = many.items.filter((i) => i.section.heading === 'Catalog');
  const lines = catalog.map((i) => i.citation.replace(/@.*/, '').replace(/.*:/, ''));
  assert.deepEqual(lines, ['10-10', '11-11', '12-12', '15-16'], 'every unit that holds the term, one each, in line order (all hold one term)');
  assert.equal(one.items.filter((i) => i.section.heading === 'Catalog').length, 1, 'default returned only one of them');
  assert.ok(catalog[0].excerpt.includes('Rounding'));
  assert.ok(catalog[1].excerpt.includes('Surcharge'));
  assert.ok(catalog[2].excerpt.includes('Discount'));
  assert.ok(catalog[3].excerpt.includes('rounding rule applies once'), 'a paragraph of the same section is a unit too');
  assert.equal(catalog[0].classification, 'Documented');
  assert.equal(catalog[1].classification, 'Assumption', 'the marked row keeps its own classification');
  assert.equal(catalog[2].classification, 'Documented', 'a neighbour of a marked row is not made an Assumption');
  assert.deepEqual(catalog.map((i) => i.match.unit), [1, 2, 3, 4].map((rank) => ({ rank, of: 4 })));
  assert.ok(catalog.every((i) => i.sectionCitation === catalog[0].sectionCitation && i.evidence.scope === 'evidence-unit'));
  // A returned unit can be read back, exactly.
  for (const i of catalog) {
    const [, rel, range] = /^source-c:(.+):(\d+-\d+)@/.exec(i.citation);
    assert.ok(read({ path: rel, lines: range }).text.length > 0);
  }
});

test('one paragraph holding two matching lines is one unit, not two', () => {
  const r = search({ terms: ['quokka'], evidence: 'unit', top: 5, unitsPerSection: 5 });
  const para = r.items.filter((i) => i.document.path === 'docs/para.md');
  assert.equal(para.length, 1);
  assert.equal(para[0].citation.endsWith(':3-4@' + C.commit.slice(0, 12)), true);
});

test('ordering is deterministic and output is bounded by top × units-per-section', () => {
  const q = { terms: ['rounding', 'rule'], evidence: 'unit', top: 3, unitsPerSection: 4 };
  const a = search(q); const b = search(q);
  assert.deepEqual(a, b);
  assert.ok(a.count <= 3 * 4);
  assert.equal(a.count, a.items.length);
  const sectionOrder = [...new Set(a.items.map((i) => i.sectionCitation))];
  const base = search({ terms: ['rounding', 'rule'], evidence: 'unit', top: 3 });
  assert.deepEqual(sectionOrder, base.items.map((i) => i.sectionCitation), 'sections rank exactly as they do for one unit');
  for (const s of sectionOrder) {
    const ranks = a.items.filter((i) => i.sectionCitation === s).map((i) => i.match.unit.rank);
    assert.deepEqual(ranks, ranks.map((_, k) => k + 1), 'unit ranks run 1..n in order');
  }
});

test('--units-per-section is validated: whole number 1-5, and only with unit evidence', () => {
  for (const bad of [0, 6, -1, 1.5, '2', NaN]) assert.throws(() => search({ ...TERMS, unitsPerSection: bad }), codeOf('INVALID_ARGUMENT'), String(bad));
  assert.throws(() => search({ terms: ['rounding'], unitsPerSection: 2 }), codeOf('INVALID_ARGUMENT'), 'section evidence cannot give several units');
  assert.throws(() => search({ terms: ['rounding'], evidence: 'section', unitsPerSection: 3 }), codeOf('INVALID_ARGUMENT'));
  assert.equal(search({ ...TERMS, unitsPerSection: 5 }).count > 0, true);
  assert.equal(search({ terms: ['rounding'], unitsPerSection: 1 }).count > 0, true, '1 is always allowed');
});

test('context accepts the option, and a module context returns more than one unit of a dense section', () => {
  const one = ks.context(project, 'source-c', { module: 'pricing', evidence: 'unit', top: 5 }, { env, now: FIXED });
  const many = ks.context(project, 'source-c', { module: 'pricing', evidence: 'unit', top: 5, unitsPerSection: 4 }, { env, now: FIXED });
  const count = (r) => r.documentedContext.length + r.unverifiedStatements.length;
  assert.ok(count(many) > count(one));
  assert.throws(() => ks.context(project, 'source-c', { module: 'pricing', unitsPerSection: 2 }, { env }), codeOf('INVALID_ARGUMENT'));
});

test('several units never bypass the sensitive-content protection or the freshness label', () => {
  const r = search({ terms: ['filler', 'password', 'service', 'yak'], evidence: 'unit', top: 5, unitsPerSection: 5 });
  assert.equal(JSON.stringify(r).includes(SECRET), false);
  const secretUnits = r.items.filter((i) => i.document.path === 'docs/secret.md');
  assert.ok(secretUnits.length > 1);
  assert.ok(secretUnits.some((i) => i.excerptWithheld), 'a unit holding or beside the secret is withheld');
  assert.ok(secretUnits.some((i) => i.excerpt), 'units further away are still returned');
  for (const i of r.items) assert.ok(i.freshness && i.freshness.status && i.confidence.reason);
  const stale = ks.search(project, 'source-c', { terms: ['rounding'], evidence: 'unit', unitsPerSection: 3 }, { env, now: new Date(FIXED.getTime() + 90 * 24 * 3600 * 1000) });
  assert.ok(stale.items.every((i) => i.freshness.status === 'stale'));
});

test('the existing fixture source behaves identically with the option unset and set to 1', () => {
  const p = fx.makeProject(ws, 'project-legacy');
  const A = fx.makeSourceA(ws);
  ks.register(p, fx.definitionA(A.dir), { by: 'Test Human' });
  ks.approve(p, 'source-a', { by: 'Test Human', reason: 'fixture' });
  ks.sync(p, 'source-a', { env });
  for (const query of [{ terms: ['checkout'] }, { terms: ['refund', 'payment'], evidence: 'unit', top: 4 }, { terms: ['declined'], path: ['docs/**'], top: 3 }, { identifierKind: 'endpoint' }]) {
    const plain = ks.search(p, 'source-a', query, { env, now: FIXED });
    const withOne = ks.search(p, 'source-a', { ...query, unitsPerSection: 1 }, { env, now: FIXED });
    assert.deepEqual({ ...withOne, query: undefined }, { ...plain, query: undefined }, JSON.stringify(query));
    assert.deepEqual(wire(ks.search(p, 'source-a', query, { env, now: FIXED })), wire(ks.search(p, 'source-a', { ...query, unitsPerSection: undefined }, { env, now: FIXED })));
  }
  const ctx = { module: 'orders', evidence: 'unit' };
  assert.deepEqual(ks.context(p, 'source-a', ctx, { env, now: FIXED }), ks.context(p, 'source-a', { ...ctx, unitsPerSection: 1 }, { env, now: FIXED }));
});

// ---------------------------------------------------------------------------------------------
// Telemetry (only with --run) and the command line
// ---------------------------------------------------------------------------------------------

function runProject(name) {
  const p = fx.makeProject(ws, name);
  const run = 'run-001__fixture';
  fs.mkdirSync(path.join(p.dataRoot, 'runs', run, 'metadata'), { recursive: true });
  ks.register(p, definitionC(C.dir), { by: 'Test Human' });
  ks.approve(p, 'source-c', { by: 'Test Human', reason: 'fixture' });
  ks.sync(p, 'source-c', { env });
  return { p, run, events: () => { const f = path.join(p.dataRoot, 'runs', run, 'metadata', 'observability', 'ObservabilityEvents.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; } };
}
function cli(p, argv) {
  const out = []; const orig = console.log;
  console.log = (s) => out.push(s);
  const prev = process.env[ks.cache.ENV_CACHE];
  process.env[ks.cache.ENV_CACHE] = ws.cacheBase;
  try { const code = main(argv, { roots: p }); return { code, json: out.length ? JSON.parse(out.join('\n')) : null }; } finally { console.log = orig; if (prev === undefined) delete process.env[ks.cache.ENV_CACHE]; else process.env[ks.cache.ENV_CACHE] = prev; }
}

test('the read command works from the command line, and writes no telemetry unless a run is named', () => {
  const t = runProject('project-cli');
  const r = cli(t.p, ['read', '--source', 'source-c', '--path', 'docs/pricing.md', '--lines', '10-10']);
  assert.equal(r.code, 0);
  assert.equal(r.json.citation, `source-c:docs/pricing.md:10-10@${C.commit.slice(0, 12)}`);
  assert.equal(t.events().length, 0, 'no run named, nothing recorded');
  assert.equal(fs.existsSync(path.join(t.p.dataRoot, 'runs', t.run, 'metadata', 'observability')), false);
  cli(t.p, ['search', '--source', 'source-c', 'rounding', '--evidence', 'unit']);
  assert.equal(t.events().length, 0);
  assert.throws(() => cli(t.p, ['read', '--source', 'source-c', '--path', '../x', '--lines', '1']), codeOf('PATH_NOT_ALLOWED'));
  assert.throws(() => cli(t.p, ['read', '--source', 'source-c', '--path', 'docs/pricing.md']), codeOf('INVALID_RANGE'));
  assert.throws(() => cli(t.p, ['read', '--source', 'source-c', '--lines', '1']), codeOf('INVALID_ARGUMENT'));
});

test('with --run, a read, a search and a context are recorded as tool spans: counts and references, never text or terms', () => {
  const t = runProject('project-telemetry');
  cli(t.p, ['read', '--source', 'source-c', '--path', 'docs/pricing.md', '--lines', '9-12', '--run', t.run]);
  cli(t.p, ['read', '--source', 'source-c', '--path', 'docs/secret.md', '--lines', '5', '--run', t.run]);
  cli(t.p, ['search', '--source', 'source-c', 'rounding', 'precedence', '--evidence', 'unit', '--units-per-section', '3', '--run', t.run]);
  cli(t.p, ['context', '--source', 'source-c', '--module', 'pricing', '--evidence', 'unit', '--run', t.run]);
  const ev = t.events();
  assert.equal(ev.length, 8, 'four calls, a start and an end each');
  assert.deepEqual(ev.filter((e) => e.type === 'TOOL_STARTED').map((e) => e.tool), ['knowledge_source.read', 'knowledge_source.read', 'knowledge_source.search', 'knowledge_source.context']);
  assert.ok(ev.every((e) => e.source === 'platform-tool'));
  const done = ev.filter((e) => e.type === 'TOOL_COMPLETED');
  assert.equal(done.length, 4);
  assert.equal(done[0].count, 4);
  assert.equal(done[0].metadata.classification, 'Assumption');
  assert.equal(done[0].metadata.citation, `source-c:docs/pricing.md:9-12@${C.commit.slice(0, 12)}`);
  assert.equal(done[1].metadata.withheld, true);
  assert.equal(done[1].metadata.charsReturned, 0);
  assert.equal(done[2].metadata.unitsPerSection, 3);
  assert.equal(done[2].metadata.termCount, 2);
  const raw = fs.readFileSync(path.join(t.p.dataRoot, 'runs', t.run, 'metadata', 'observability', 'ObservabilityEvents.jsonl'), 'utf8');
  for (const forbidden of [SECRET, 'Whole numbers', 'precedence', 'rounded up']) assert.equal(raw.includes(forbidden), false, forbidden);
  // The spans close properly, so the existing observability validation sees a complete stream for them.
  const { readEvents } = require('../../observability/recorder');
  const r = readEvents({ runFolder: t.run, dataRoot: t.p.dataRoot });
  assert.equal(r.ok, true);
  assert.deepEqual(new Set(ev.filter((e) => e.type === 'TOOL_STARTED').map((e) => e.spanId)), new Set(done.map((e) => e.spanId)));
});

test('a failed call is recorded as TOOL_FAILED with its code, and is still refused to the caller', () => {
  const t = runProject('project-telemetry-fail');
  assert.throws(() => cli(t.p, ['read', '--source', 'source-c', '--path', 'docs/pricing.md', '--lines', '1-500', '--run', t.run]), codeOf('INVALID_RANGE'));
  const ev = t.events();
  assert.deepEqual(ev.map((e) => e.type), ['TOOL_STARTED', 'TOOL_FAILED']);
  assert.equal(ev[1].errorType, 'INVALID_RANGE');
});

test('--run must name an existing run of this project, and a bad one is refused before anything is read or recorded', () => {
  const t = runProject('project-telemetry-bad');
  for (const bad of ['../outside', 'nope', 'a/b', '..', '', 'run\\x']) {
    assert.throws(() => cli(t.p, ['read', '--source', 'source-c', '--path', 'docs/pricing.md', '--lines', '1', '--run', bad]), codeOf('INVALID_ARGUMENT'), JSON.stringify(bad));
  }
  assert.throws(() => cli(t.p, ['read', '--source', 'source-c', '--path', 'docs/pricing.md', '--lines', '1', '--run']), codeOf('INVALID_ARGUMENT'), 'a bare --run');
  assert.equal(fs.existsSync(path.join(ws.root, 'outside')), false);
});

test('a telemetry failure never changes the result: it is reported and the read still succeeds', () => {
  const t = runProject('project-telemetry-warn');
  const warnings = [];
  // The stream is made unwritable by putting a directory where the events file must go.
  const dir = path.join(t.p.dataRoot, 'runs', t.run, 'metadata', 'observability');
  fs.mkdirSync(path.join(dir, 'ObservabilityEvents.jsonl'), { recursive: true });
  const result = track({ dataRoot: t.p.dataRoot, run: t.run, tool: 'knowledge_source.read', warn: (m) => warnings.push(m) }, () => ({ ok: true }), () => ({ count: 1 }));
  assert.deepEqual(result, { ok: true });
  assert.ok(warnings.length >= 1, 'the failure was surfaced');
});

test('os temp cleanup sanity: the tests used only their own workspace', () => {
  assert.ok(ws.root.startsWith(os.tmpdir()));
});

// Release fix: Stage 1 passes --max-lines 20 on every read. This pins the exact boundary the skill relies on: a caller-set
// limit of 20 refuses a 21-line range, and a 22-line range (the Stage 1 overrun), and accepts exactly 20.
test('a caller-set --max-lines 20 refuses a 21-line and a 22-line range and accepts exactly 20', () => {
  for (const range of ['1-21', '7-28']) assert.throws(() => read({ path: 'docs/long.md', lines: range, maxLines: 20 }), codeOf('INVALID_RANGE'), range);
  const ok = read({ path: 'docs/long.md', lines: '9-28', maxLines: 20 });
  assert.equal(ok.lines.count, 20);
  assert.equal(ok.limits.maxLines, 20);
});
