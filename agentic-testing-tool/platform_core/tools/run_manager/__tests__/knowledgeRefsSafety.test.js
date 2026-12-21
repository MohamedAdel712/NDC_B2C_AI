'use strict';


// External knowledge may never stand in for a requirement or define an expected value.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { knowledgeRefsIn } = require('../knowledgeRefs');
const { parseTraceability } = require('../scopeApproval');
const { rootGraph, findGaps } = require('../traceGraph');
const { parseDesignAssertions } = require('../assertionContract');

const CITATION = 'kb:docs/overview.md:66-74@c24cd727f2cb';
const matrix = (rows) => ['| Test Case ID | Requirement Reference | Discovery Reference | Acceptance Criteria Reference |', '|---|---|---|---|', ...rows].join('\n');
const table = (source, requirement) => `| Assertion ID | Expected | Expected Source | Check | Requirement |\n|---|---|---|---|---|\n| A1 | Hidden | ${source} | equals | ${requirement} |`;

test('knowledge references are recognised in both forms, and nothing else is', () => {
  assert.deepEqual(knowledgeRefsIn(`see K-07 and ${CITATION}; also K-1`), ['K-07', CITATION, 'K-1']);
  for (const s of ['AC-07', 'BR-12', 'FINDING-3', 'TC-ORD-001', 'PRD §4', 'KK-07', 'PK-07', 'K07', 'Test Data', 'docs/spec.md:12-14', 'abc:docs/x.md:1-2', 'PRD_UserStories.md US 5 §Branch Details']) {
    assert.deepEqual(knowledgeRefsIn(s), [], s);
  }
});

test('a Supporting Knowledge item or citation in a requirement column is recorded apart and never read as a requirement', () => {
  const t = parseTraceability(matrix([
    '| TC-A-001 | AC-02 | — | — |',
    '| TC-A-002 | K-10 | — | — |',
    `| TC-A-003 | AC-02 / ${CITATION} | — | — |`,
    '| TC-A-004 | — | — | K-07 |',
  ]));
  assert.deepEqual(t['TC-A-001'], { dependsOn: ['AC-02'], external: [], covers: ['AC-02'], knowledgeRefs: [] });
  assert.deepEqual(t['TC-A-002'].dependsOn, []);
  assert.deepEqual(t['TC-A-002'].knowledgeRefs, ['K-10']);
  assert.deepEqual(t['TC-A-003'].dependsOn, ['AC-02'], 'the real requirement still counts');
  assert.deepEqual(t['TC-A-003'].knowledgeRefs, [CITATION]);
  assert.deepEqual(t['TC-A-004'].knowledgeRefs, ['K-07'], 'the Acceptance Criteria column is checked too');
});

function fixture(rows, cases) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kref-'));
  fs.mkdirSync(path.join(dir, 'context'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test_design'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'context', 'ProjectContext.md'), '# Project Context\n\n## 2. In Scope\n\n| Area | Why | Source |\n|---|---|---|\n| AC-02 Pay | core | PRD §5 |\n');
  fs.writeFileSync(path.join(dir, 'test_design', 'TestCases_Fixture.md'), ['# Test Cases', '', ...cases.flatMap((c) => [`### ${c} — case`, '', '**Priority:** P2', ''])].join('\n'));
  fs.writeFileSync(path.join(dir, 'test_design', 'TraceabilityMatrix.md'), `# Matrix\n\n${matrix(rows)}\n`);
  return dir;
}

test('the trace check reports a knowledge item or citation cited as a requirement, and only that', () => {
  const dir = fixture([
    '| TC-F-001 | AC-02 | — | — |',
    '| TC-F-002 | K-10 | — | — |',
    `| TC-F-003 | AC-02 / ${CITATION} | — | — |`,
  ], ['TC-F-001', 'TC-F-002', 'TC-F-003']);
  try {
    const gaps = findGaps([rootGraph(dir, { dir, label: 'fixture' }, { executions: false })]);
    const k = gaps.filter((g) => g.kind === 'knowledge-cited-as-requirement');
    assert.deepEqual(k.map((g) => g.item), ['TC-F-002', 'TC-F-003']);
    assert.match(k[0].detail, /K-10/);
    assert.equal(gaps.some((g) => g.item === 'TC-F-001' && /knowledge/.test(g.kind)), false, 'a real requirement is unaffected');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Supporting Knowledge section content in a Project Context defines no requirement', () => {
  const dir = fixture(['| TC-S-001 | AC-02 | — | — |'], ['TC-S-001']);
  try {
    fs.appendFileSync(path.join(dir, 'context', 'ProjectContext.md'), '\n## 9. Supporting Knowledge\n\n| Item | Summary |\n|---|---|\n| K-01 | quotes BR-99 from a source |\n\n## 10. Notes\n\nBR-77 is defined here.\n');
    const g = rootGraph(dir, { dir, label: 'fixture' }, { executions: false });
    assert.equal(g.context.defined.has('BR-99'), false);
    assert.equal(g.context.defined.has('K-01'), false);
    assert.equal(g.context.defined.has('BR-77'), true, 'the section ends at the next level-2 heading');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the assertion contract refuses external knowledge as Expected Source or Requirement', () => {
  for (const [source, requirement, label] of [['K-07', 'AC-02', 'Expected Source'], [CITATION, 'AC-02', 'Expected Source'], ['AC-02', 'K-07', 'Requirement'], ['Test Data', CITATION, 'Requirement']]) {
    const { issues } = parseDesignAssertions(table(source, requirement));
    assert.equal(issues.length, 1, `${source} / ${requirement}`);
    assert.match(issues[0], new RegExp(`A1: ${label} cites external knowledge`));
  }
  const both = parseDesignAssertions(table('K-07', 'K-07')).issues;
  assert.equal(both.length, 2);
});

test('the assertion contract still accepts every legitimate source and requirement', () => {
  for (const [source, requirement] of [['AC-02', 'AC-02'], ['FINDING-3', 'AC-02'], ['Test Data', 'BR-4'], ['API contract POST /api/orders/pay response.status', 'AC-02'], ['discovery/findings/FINDING-3/metadata.md', 'BR-24'], ['AC-02', '§2.4']]) {
    assert.deepEqual(parseDesignAssertions(table(source, requirement)).issues, [], `${source} / ${requirement}`);
  }
});
