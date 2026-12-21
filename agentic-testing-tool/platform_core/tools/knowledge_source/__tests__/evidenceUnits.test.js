'use strict';

// Phase 4.1: classification at the smallest reliable evidence unit, opt-in (`evidence: 'unit'`), conservative.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const ks = require('../index');
const { splitUnits, classifyUnit, unitAt } = require('../evidenceUnits');
const { buildItem } = require('../evidence');
const { indexDocument } = require('../markdownIndex');
const { normalizeDefinition } = require('../registry');
const fx = require('./fixtures');

const MARKERS = ['[inferred', '(inferred)'];
const DEF = normalizeDefinition({ id: 'unit-src', repoUrl: 'https://example.invalid/org/repo', branch: 'main', include: ['**/*.md'], markers: { inferred: MARKERS, generated: [] } });
const MANIFEST = { commit: 'b'.repeat(40), commitDate: new Date().toISOString() };
const FRESH = { status: 'current' };

/** Indexes a one-file document and returns a helper that builds the item for the section and line holding `needle`. */
function doc(text, rel = 'docs/page.md') {
  const indexed = indexDocument(rel, text, DEF);
  const lines = text.split('\n');
  const at = (needle, mode = 'unit') => {
    const line = lines.findIndex((l) => l.includes(needle)) + 1;
    assert.ok(line > 0, `fixture has "${needle}"`);
    const section = indexed.sections.find((s) => s.start <= line && line <= s.end);
    return buildItem({ definition: DEF, manifest: MANIFEST, doc: indexed, section, sectionText: lines.slice(section.start - 1, section.end).join('\n'), freshness: FRESH, retrievedAt: 'now', focusTerms: [needle.toLowerCase()], focusLine: line, evidenceMode: mode });
  };
  return { indexed, at, lines };
}

test('1. a documented paragraph followed by an inferred paragraph: only the inferred one is an Assumption', () => {
  const d = doc('# Page\n\n## Refunds\n\nRefunds go through the quote endpoint first.\nThe quote is valid for ten minutes.\n\nPartial refunds round down [inferred].\n');
  const ok = d.at('quote endpoint');
  assert.equal(ok.classification, 'Documented');
  assert.equal(ok.evidence.scope, 'evidence-unit');
  assert.equal(ok.evidence.sectionClassification, 'Assumption', 'the section as a whole still reads as before');
  assert.equal(ok.evidence.unit.lines, '5-6', 'multi-line paragraph cited as one unit');
  assert.match(ok.confidence.reason, /unmarked, although other statements in its section are marked/);
  const bad = d.at('round down');
  assert.equal(bad.classification, 'Assumption');
  assert.equal(bad.confidence.level, 'low');
  assert.equal(bad.evidence.unit.lines, '8-8');
  // Section mode — the default — is exactly the old behaviour.
  const legacy = d.at('quote endpoint', 'section');
  assert.equal(legacy.classification, 'Assumption');
  assert.equal(legacy.evidence.scope, 'section');
  assert.equal(legacy.citation, legacy.sectionCitation);
  assert.equal(legacy.citation, 'unit-src:docs/page.md:3-8@bbbbbbbbbbbb');
});

test('2. mixed list items: each item stands alone, and a marked parent or lead-in covers its items', () => {
  const d = doc([
    '# Page', '', '## Rules', '',
    '- A booking can be reissued once per ticket.',
    '- The fee comes from the vendor quote (inferred).',
    '- Child item parent', '  - nested child detail',
    '- Marked parent [inferred]', '  - nested under a marked parent',
    '', 'These apply to staging only [inferred]:', '', '- led-in item one', '- led-in item two',
  ].join('\n'));
  assert.equal(d.at('reissued once').classification, 'Documented');
  assert.equal(d.at('vendor quote').classification, 'Assumption');
  assert.equal(d.at('nested child detail').classification, 'Documented');
  const nested = d.at('nested under a marked parent');
  assert.equal(nested.classification, 'Assumption');
  assert.match(nested.evidence.unit.reason, /parent list item/);
  const led = d.at('led-in item one');
  assert.equal(led.classification, 'Assumption');
  assert.match(led.evidence.unit.reason, /sentence introducing it/);
});

test('3. a table with inferred rows: rows are classified one by one, and a marked header covers every row', () => {
  const d = doc([
    '# Page', '', '## Endpoints', '',
    '| Verb | Path | Note |', '|---|---|---|',
    '| POST | /api/a | stable |', '| POST | /api/b | rows read in October [inferred still true] |', '| GET | /api/c | stable |',
    '', '## Guesses', '', '| Item | Value (inferred) |', '|---|---|', '| alpha | one |',
  ].join('\n'));
  assert.equal(d.at('/api/a').classification, 'Documented');
  assert.equal(d.at('/api/b').classification, 'Assumption');
  assert.equal(d.at('/api/c').classification, 'Documented');
  assert.equal(d.at('/api/c').evidence.unit.kind, 'table-row');
  assert.equal(d.at('/api/c').citation, 'unit-src:docs/page.md:9-9@bbbbbbbbbbbb');
  const row = d.at('alpha');
  assert.equal(row.classification, 'Assumption');
  assert.match(row.evidence.unit.reason, /table header/);
});

test('4. an inferred marker in a heading applies to the whole section', () => {
  const d = doc('# Page\n\n## Settlement timing (inferred)\n\nSettlement runs nightly.\n\nIt posts to the ledger.\n');
  const item = d.at('runs nightly');
  assert.equal(item.classification, 'Assumption');
  assert.match(item.evidence.unit.reason, /section heading/);
});

test('5. ambiguous statements stay conservative', () => {
  const d = doc([
    '# Page', '', '## Mixed', '',
    'The gateway retries twice [inferred].', '',
    'This also applies to the refund call.', '',
    'A separate, unmarked statement about timeouts.', '',
    '```', 'retries: 2', '```', '',
    '> quoted note about retries', '',
  ].join('\n'));
  const back = d.at('applies to the refund call');
  assert.equal(back.classification, 'Assumption');
  assert.match(back.evidence.unit.reason, /refers back/);
  assert.equal(d.at('separate, unmarked').classification, 'Documented');
  assert.equal(d.at('retries: 2').classification, 'Assumption', 'code in a marked section');
  assert.equal(d.at('quoted note').classification, 'Assumption', 'quote in a marked section');
  // No match on a body line (heading-only match): the item stays section-scoped, never guessed.
  const indexed = d.indexed; const section = indexed.sections.find((s) => s.heading === 'Mixed');
  const headingOnly = buildItem({ definition: DEF, manifest: MANIFEST, doc: indexed, section, sectionText: d.lines.slice(section.start - 1, section.end).join('\n'), freshness: FRESH, retrievedAt: 'now', focusTerms: ['mixed'], focusLine: section.start, evidenceMode: 'unit' });
  assert.equal(headingOnly.evidence.scope, 'section');
  assert.equal(headingOnly.classification, 'Assumption');
  assert.equal(headingOnly.evidence.unit, null);
});

test('6. multi-line evidence: a wrapped paragraph and a list item with continuation lines are one unit each', () => {
  const lines = ['## S', '', 'line one of a paragraph', 'line two of it', '', '- item first line', '  continued here', '  and here', '- next item'];
  const split = splitUnits(lines, 10, 2);
  assert.deepEqual(split.units.map((u) => [u.kind, u.start, u.end]), [['paragraph', 12, 13], ['list-item', 15, 17], ['list-item', 18, 18]]);
  assert.equal(unitAt(split, 16).start, 15);
  assert.equal(unitAt(split, 10), null, 'the heading is not a unit');
  assert.equal(unitAt(split, 14), null, 'a blank line is not a unit');
  assert.equal(classifyUnit(split.units[1], split, MARKERS).classification, 'Documented');
});

test('7. citations: the unit citation points at exactly the unit, the section citation is always kept', () => {
  const text = '# Page\n\n## Flow\n\nStep one happens.\n\nStep two happens [inferred].\n\n| a | b |\n|---|---|\n| row | value |\n';
  const d = doc(text);
  for (const [needle, lines] of [['Step one', '5-5'], ['Step two', '7-7'], ['row', '11-11']]) {
    const item = d.at(needle);
    assert.equal(item.evidence.unit.lines, lines);
    assert.equal(item.citation, `unit-src:docs/page.md:${lines}@bbbbbbbbbbbb`);
    assert.equal(item.sectionCitation, 'unit-src:docs/page.md:3-11@bbbbbbbbbbbb');
    assert.equal(item.section.lines, '3-11');
    const [a, b] = lines.split('-').map(Number);
    assert.ok(d.lines.slice(a - 1, b).join('\n').includes(needle), 'the cited lines hold the evidence');
  }
});

test('8. a narrower excerpt never bypasses the sensitive-content scan — the unit and both neighbours are scanned', () => {
  const secret = `password=${fx.SECRET_VALUE}`;
  const d = doc(`# Page\n\n## Access\n\nThe service uses ${secret} for staging.\n\nThe health check is public.\n\nOwner owner.person@example.invalid manages it.\n\nUnrelated closing statement.\n`);
  const middle = d.at('health check');
  assert.equal(middle.excerpt, null, 'clean unit, but its neighbours hold a secret and an e-mail');
  assert.deepEqual(middle.excerptWithheld.kinds.sort(), ['credential', 'email']);
  const own = d.at('uses password');
  assert.equal(own.excerpt, null);
  assert.equal(JSON.stringify([middle, own]).includes(fx.SECRET_VALUE), false);
  const far = d.at('closing statement');
  assert.equal(far.excerpt, null, 'its neighbour holds the e-mail');
  const clean = doc('# Page\n\n## Calm\n\nFirst calm line.\n\nSecond calm line.\n\nThird calm line.\n').at('Second calm');
  assert.equal(clean.excerpt, 'Second calm line.');
  assert.ok(clean.excerpt.length <= DEF.policy.maxExcerptChars);
});

// ---------------------------------------------------------------------------------------------
// 9. End to end on the generic fixtures, through the public interface
// ---------------------------------------------------------------------------------------------

let ws; let A; let B; let p; let env;
before(() => {
  ws = fx.makeWorkspace(); A = fx.makeSourceA(ws); B = fx.makeSourceB(ws); p = fx.makeProject(ws, 'project-units'); env = { [ks.cache.ENV_CACHE]: ws.cacheBase };
  ks.register(p, fx.definitionA(A.dir), { by: 'Test Human' }); ks.approve(p, 'source-a', { by: 'Test Human', reason: 'fixture' }); ks.sync(p, 'source-a', { env });
  ks.register(p, fx.definitionB(B.dir), { by: 'Test Human' }); ks.approve(p, 'source-b', { by: 'Test Human', reason: 'fixture' }); ks.sync(p, 'source-b', { env });
});
after(() => ws.cleanup());

test('9. the same engine, both fixture sources: default output unchanged, unit mode narrows only where it can', () => {
  // Source A — "Refund step" holds an unverified sentence; the endpoint sentence beside it is in the same paragraph.
  const sec = ks.search(p, 'source-a', { terms: ['/api/orders/refund'] }, { env }).items[0];
  const uni = ks.search(p, 'source-a', { terms: ['/api/orders/refund'], evidence: 'unit' }, { env }).items[0];
  assert.equal(sec.evidence.scope, 'section');
  assert.equal(sec.citation, sec.sectionCitation);
  assert.equal(uni.evidence.scope, 'evidence-unit');
  assert.equal(uni.classification, 'Assumption', 'the marker is in the very same paragraph — still an Assumption');
  // Source B has no markers: unit mode changes nothing but the narrower citation.
  const b = ks.search(p, 'source-b', { terms: ['reviewers'], evidence: 'unit' }, { env }).items[0];
  assert.equal(b.classification, 'Documented');
  assert.equal(b.citation, `source-b:README.md:7-7@${B.commit.slice(0, 12)}`);
  assert.equal(b.sectionCitation, `source-b:README.md:5-7@${B.commit.slice(0, 12)}`);
  // Never Verified or Deployed, in any mode.
  for (const mode of ['section', 'unit']) {
    for (const i of ks.search(p, 'source-a', { terms: ['checkout'], top: 50, evidence: mode }, { env }).items) assert.ok(['Documented', 'Assumption'].includes(i.classification));
    const c = ks.context(p, 'source-a', { module: 'orders', evidence: mode }, { env });
    assert.ok([...c.documentedContext, ...c.unverifiedStatements].every((i) => i.evidence.scope === (mode === 'unit' ? i.evidence.scope : 'section')));
    assert.ok(c.scenarioSuggestions.every((i) => i.classification === 'Assumption'), 'scenario suggestions stay Assumption in every mode');
  }
  assert.throws(() => ks.search(p, 'source-a', { terms: ['x'], evidence: 'verified' }, { env }), (e) => e.code === 'INVALID_ARGUMENT');
});

test('unit mode is never less conservative than section mode: whenever the section is unmarked, so is every unit, and vice versa', () => {
  const texts = [
    '## S\n\n| Item | Value (inferred) |\n|---|---|\n| alpha | one |',
    '## S\n\n<!-- [inferred] guess -->\n\nPlain statement.',
    '## S\n\nPlain one.\n\nPlain two.',
    '## S (inferred)\n\nPlain.',
  ];
  for (const t of texts) {
    const indexed = indexDocument('docs/x.md', t, DEF);
    const section = indexed.sections[0];
    const split = splitUnits(t.split('\n'), section.start, section.level);
    for (const u of split.units.filter((x) => x.kind !== 'comment')) {
      const c = classifyUnit(u, split, MARKERS).classification;
      if (!section.inferred) assert.equal(c, 'Documented', t);
      if (section.inferred && c === 'Documented') assert.match(classifyUnit(u, split, MARKERS).reason, /although|unmarked statement in a section/, t);
    }
  }
});

test('5b. a back-reference is caught through Markdown emphasis and in list items', () => {
  const d = doc([
    '# Page', '', '## Branches', '',
    'The screens live on a feature branch [inferred].', '',
    '**Also on the branch:** the history accordion.', '',
    '_This_ means the build matters.', '',
    'Independent statement about routing.', '',
    '- first item (inferred)', '- these follow from it', '- an independent item',
  ].join('\n'));
  assert.equal(d.at('history accordion').classification, 'Assumption');
  assert.equal(d.at('build matters').classification, 'Documented', 'its neighbour above is the bold paragraph, which carries no marker itself');
  assert.equal(d.at('Independent statement').classification, 'Documented');
  assert.equal(d.at('these follow').classification, 'Assumption');
  assert.equal(d.at('an independent item').classification, 'Documented');
});

test('Phase 5.2: context with --evidence unit cites the statement, never a wider range, and the default stays section', () => {
  const lines = (c) => { const m = /:(\d+)-(\d+)@/.exec(c); return m ? Number(m[2]) - Number(m[1]) + 1 : 0; };
  const within = (u, s) => { const a = /:(\d+)-(\d+)@/.exec(u); const b = /:(\d+)-(\d+)@/.exec(s); return Number(a[1]) >= Number(b[1]) && Number(a[2]) <= Number(b[2]); };
  const items = (mode) => { const c = ks.context(p, 'source-a', { module: 'orders', ...(mode ? { evidence: mode } : {}) }, { env }); return [...c.documentedContext, ...c.unverifiedStatements, ...c.scenarioSuggestions]; };
  const def = items(); const sec = items('section'); const uni = items('unit');
  // Backward compatibility: no option is exactly section mode.
  assert.deepEqual(def.map((i) => [i.citation, i.classification]), sec.map((i) => [i.citation, i.classification]));
  assert.ok(def.every((i) => i.evidence.scope === 'section' && i.citation === i.sectionCitation));
  // Precision: every unit citation lies inside its section citation, and at least one is strictly narrower.
  assert.ok(uni.length > 0);
  for (const i of uni) { assert.ok(within(i.citation, i.sectionCitation), i.citation); assert.ok(lines(i.citation) <= lines(i.sectionCitation)); }
  assert.ok(uni.some((i) => i.evidence.scope === 'evidence-unit' && lines(i.citation) < lines(i.sectionCitation)), 'unit mode narrows at least one citation');
  // The same sections are returned either way; only the cited range may narrow.
  assert.deepEqual(uni.map((i) => i.sectionCitation).sort(), sec.map((i) => i.sectionCitation).sort());
});
