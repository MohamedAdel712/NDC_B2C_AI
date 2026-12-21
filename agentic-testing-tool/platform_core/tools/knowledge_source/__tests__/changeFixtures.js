'use strict';

// A deterministic "knowledge changes" world: a source repository with three versions, and a project whose
// approved artifacts can be linked to those changes only through the approved L1–L3 links.

const fs = require('fs');
const path = require('path');
const ks = require('../index');
const fx = require('./fixtures');

const V1 = {
  'docs/guide/checkout.md': '# Checkout flow\n\n## Payment step\n\nThe basket is paid through `POST /api/orders/pay`.\n\n## Refund step\n\nRefunds go through `POST /api/orders/refund`.\n',
  'docs/guide/moved.md': '# Notes\n\n## Archive\n\nOld text kept as it was.\n',
  'docs/guide/removed.md': '# Retired\n\n## Gone\n\nThis page will be deleted.\n',
  'docs/rules/basket.md': '# Basket rules\n\n## Limits\n\nA basket holds at most 20 lines.\n',
  'docs/misc/team.md': '# Team\n\n## Rhythm\n\nThe team meets on Mondays.\n',
};
const V2 = {
  'docs/guide/checkout.md': '# Checkout flow\n\n## Payment step\n\nThe basket is paid through `POST /api/orders/pay`. Declined cards now return E-409 (WI-1001).\n\n## Refund step\n\nRefunds go through `POST /api/orders/refund` within 14 days. [unverified] Partial refunds round down.\n',
  'docs/archive/moved.md': V1['docs/guide/moved.md'],
  'docs/guide/added.md': '# New page\n\n## Fresh\n\nA brand new statement.\n',
  'docs/rules/basket.md': '# Basket rules\n\n## Limits\n\nA basket holds at most 30 lines.\n',
  'docs/misc/team.md': '# Team\n\n## Rhythm\n\nThe team meets on Tuesdays.\n',
};

const definitionC = (repoDir, overrides = {}) => ({
  id: 'source-c', repoUrl: repoDir, branch: 'main', include: ['docs/**/*.md'],
  identifierPatterns: [
    { kind: 'endpoint', regex: '/api/[A-Za-z0-9/_-]+' },
    { kind: 'error-code', regex: '\\bE-\\d{3}\\b' },
    { kind: 'work-item', regex: '\\bWI-\\d{4}\\b', confidence: 'low' },
  ],
  aliases: [{ entity: 'checkout', terms: ['Checkout', 'basket'], maps: ['module:orders'] }],
  documentRoles: [{ role: 'business-rules', paths: ['docs/rules/**'] }],
  markers: { inferred: ['[unverified]'], generated: [] },
  impactCategories: [
    { category: 'api-contract', when: { identifierKinds: ['endpoint'] } },
    { category: 'business-rule', when: { roles: ['business-rules'] } },
    { category: 'historical', when: { paths: ['docs/archive/**'] } },
  ],
  policy: { maxCacheMb: 20 },
  ...overrides,
});

function writeVersion(dir, files, remove = []) {
  for (const r of remove) fs.rmSync(path.join(dir, r), { force: true });
  for (const [rel, text] of Object.entries(files)) fx.write(dir, rel, text);
  return fx.commitAll(dir, 'version');
}

const T0 = Date.parse('2031-01-01T00:00:00Z');
const at = (n) => new Date(T0 + n * 60000);

/** Builds the world: v1 synced (snapshot 1), v2 synced (snapshot 2). Returns everything a test needs. */
function makeChangeWorld() {
  const ws = fx.makeWorkspace();
  const repo = path.join(ws.root, 'repo-c');
  fs.mkdirSync(repo, { recursive: true });
  fx.git(repo, ['init', '--quiet', '--initial-branch=main']);
  const v1 = writeVersion(repo, V1);
  const p = fx.makeProject(ws, 'project-impact');
  const env = { [ks.cache.ENV_CACHE]: ws.cacheBase };
  ks.register(p, definitionC(repo), { by: 'Test Human' });
  ks.approve(p, 'source-c', { by: 'Test Human', reason: 'fixture' });
  const s1 = ks.sync(p, 'source-c', { env, now: at(1) });
  const v2 = writeVersion(repo, V2, ['docs/guide/moved.md', 'docs/guide/removed.md']);
  const s2 = ks.sync(p, 'source-c', { env, now: at(2) });
  return { ws, repo, p, env, v1, v2, s1, s2 };
}

// ------------------------------------------------------------------ project artifacts (impact side)

const caseBlock = ({ id, title, steps = 'Open the page.', expected = 'It works.', priority = 'P2', tags = 'Functional', assertions = null }) => [
  `### ${id} — ${title}`, '',
  `**Objective:** ${title}.`, '',
  '**Steps:**', `1. ${steps}`, '',
  `**Expected Result:** ${expected}`, '',
  `**Priority:** ${priority}`, '',
  `**Tags:** ${tags}`, '',
  '**Review:** Approved', '',
  ...(assertions ? ['**Assertions:**', '', '| Assertion ID | Expected | Expected Source | Check | Requirement |', '|---|---|---|---|---|', assertions, ''] : []),
].join('\n');

function context({ title, status, rows, supporting = '' }) {
  return [`# Project Context — ${title}`, '', '| Field | Value |', '|---|---|', `| Status | ${status} |`, '',
    '## 2. In Scope for This Module', '', '| Area / Screen / Flow | Why in scope | PRD Reference |', '|---|---|---|', ...rows, '', supporting].join('\n');
}

function scope(dataRoot, rel, { pc, cases, matrix }) {
  const dir = path.join(dataRoot, rel);
  fx.write(dir, 'context/ProjectContext.md', pc);
  if (cases) fx.write(dir, `test_design/TestCases_${path.basename(rel)}.md`, `# Test Cases\n\n${cases.map(caseBlock).join('\n')}\n`);
  if (matrix) fx.write(dir, 'test_design/TraceabilityMatrix.md', ['# Matrix', '', '| Test Case ID | Requirement Reference | Discovery Reference |', '|---|---|---|', ...matrix.map(([id, req]) => `| ${id} | ${req} | — |`), ''].join('\n'));
  return dir;
}

/** The project's scopes. `orders` is approved and cites v1; `billing` is approved and unrelated; `drafts` is not approved. */
function makeProjectArtifacts(world) {
  const { dataRoot } = world.p;
  const c1 = world.v1.slice(0, 12);
  const supporting = (status) => ['## 9. Supporting Knowledge (external, non-authoritative)', '', '### 9.1 Documented context', '',
    '| ID | Topic | Summary | Classification | Freshness | Citation | Relates to (§2 area / §3.1 boundary) |', '|---|---|---|---|---|---|---|',
    `| K-01 | Payment | Paid through the pay endpoint. | Documented | current | \`source-c:docs/guide/checkout.md:5-5@${c1}\` | AC-02 / AC1 |`,
    `| K-02 | Refund | Refund endpoint. | Documented | current | \`source-c:docs/guide/checkout.md:9-9@deadbeef0000\` | BR-1 |`, '', `<!-- ${status} -->`].join('\n');
  scope(dataRoot, 'modules/orders', {
    pc: context({ title: 'Orders', status: 'Approved', rows: ['| AC-02 Pay with card | core | PRD §5 |', '| BR-1 Basket total | core | PRD §4 |', '| AC1 Legacy payment label | legacy | PRD §6 |'], supporting: supporting('approved') }),
    cases: [
      { id: 'TC-ORD-001', title: 'Pay assertion', assertions: '| A1 | 200 | API contract POST /api/orders/pay response.status | equals | BR-1 |' },
      { id: 'TC-ORD-002', title: 'Refund steps', steps: 'Call POST /api/orders/refund for a booked order.' },
      { id: 'TC-ORD-003', title: 'Pay with card via requirement' },
      { id: 'TC-ORD-004', title: 'Smoke login', tags: 'Smoke' },
      { id: 'TC-ORD-005', title: 'Unrelated low priority', priority: 'P3' },
      { id: 'TC-ORD-006', title: 'Legacy label case' },
      { id: 'TC-ORD-007', title: 'Work item and keyword only', steps: 'Check basket totals for WI-1001.' },
      { id: 'TC-ORD-008', title: 'Prefix collision', steps: 'Call GET /api/orders/payment-history.' },
    ],
    matrix: [['TC-ORD-001', 'BR-1'], ['TC-ORD-002', 'BR-1'], ['TC-ORD-003', 'AC-02'], ['TC-ORD-004', 'BR-1'], ['TC-ORD-005', 'BR-1'], ['TC-ORD-006', 'AC1'], ['TC-ORD-007', 'BR-1'], ['TC-ORD-008', 'BR-1']],
  });
  scope(dataRoot, 'modules/billing', {
    pc: context({ title: 'Billing', status: 'Approved', rows: ['| BR-7 Invoices | core | PRD §8 |'] }),
    cases: [{ id: 'TC-BIL-001', title: 'Refund invoice', steps: 'Issue a refund invoice for the basket.', tags: 'Regression' }],
    matrix: [['TC-BIL-001', 'BR-7']],
  });
  scope(dataRoot, 'modules/drafts', {
    pc: context({ title: 'Drafts', status: 'Draft', rows: ['| AC-09 Draft | x | PRD §9 |'], supporting: supporting('draft') }),
    cases: [{ id: 'TC-DRF-001', title: 'Draft case' }],
    matrix: [['TC-DRF-001', 'AC-09']],
  });
  fs.mkdirSync(path.join(dataRoot, 'runs', 'run-001__fixture'), { recursive: true });
}

/** Every file path and byte under a folder, for "nothing was written" checks. */
function treeHash(dir) {
  const crypto = require('crypto');
  const h = crypto.createHash('sha256');
  (function walk(d) { let e = []; try { e = fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)); } catch { return; } for (const x of e) { const f = path.join(d, x.name); if (x.isDirectory()) walk(f); else h.update(`${path.relative(dir, f)}\n`).update(fs.readFileSync(f)); } })(dir);
  return h.digest('hex');
}

module.exports = { V1, V2, definitionC, writeVersion, makeChangeWorld, makeProjectArtifacts, treeHash, at };
