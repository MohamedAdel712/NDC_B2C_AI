// Per-owner run numbering (run_manager.md §5.1.1).
//
// Each Feature/module numbers its own runs — `checkout-run-003` is the third Checkout run whatever
// other modules did meanwhile — so parallel branches stop minting colliding run-006/run-007 folders.
// Existing runs move onto the convention only through the plan-then-apply rename in renameRuns.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  deriveRunOwner, normalizeRunOwner, formatRunIndex, nextRunIndex, generateRunFolderName,
  parseRunFolderName,
} = require('../runFolderName');
const { createRun, CreateRunError } = require('../createRun');
const { listRuns, setActiveRun, readActiveRun } = require('../activeRun');
const { resolveRunFolder, loadIndex } = require('../runFolderIndex');
const { planRefinement } = require('../runLineage');
const {
  planRunRenames, applyRunRenames, rewriteReferences, RenameRunsError,
} = require('../renameRuns');

const NOW = new Date(2026, 9, 8, 10, 0, 0);

function makeDataRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-owner-'));
  const runsDir = path.join(root, 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  return { root, runsDir };
}
const cleanup = (root) => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

/** Writes a run folder as an older branch would have: bare run-NNN, scope fields in run.json. */
function seedRun(runsDir, folderName, meta) {
  fs.mkdirSync(path.join(runsDir, folderName, 'metadata'), { recursive: true });
  fs.writeFileSync(
    path.join(runsDir, folderName, 'metadata', 'run.json'),
    JSON.stringify({ folderName, ...meta }, null, 2)
  );
  fs.writeFileSync(path.join(runsDir, folderName, 'metadata', 'RunManifest.md'), `# Run ${folderName}\n`);
}

const mod = (module, extra = {}) => ({ modules: [module], moduleScope: 'single', ...extra });

// ── owner derivation ─────────────────────────────────────────────────────────────────────────────

test('deriveRunOwner reads the owner from run.json scope fields, never from the target text', () => {
  assert.equal(deriveRunOwner(mod('checkout')), 'checkout');
  assert.equal(deriveRunOwner({ modules: ['customers'] }), 'customers');
  assert.equal(deriveRunOwner({ modules: ['orders', 'customers'] }), 'customers+orders', 'sorted, so order is irrelevant');
  assert.equal(deriveRunOwner({ modules: ['customers'], moduleFeature: 'bulk-export' }), 'customers.bulk-export');
  assert.equal(deriveRunOwner({ modules: ['customers', 'orders'], moduleScope: 'full-project' }), null);
  assert.equal(deriveRunOwner({ target: 'Checkout-GuestFlow' }), null, 'nothing recorded → no owner');
  assert.equal(deriveRunOwner({}), null);
});

test('a classic Feature run must name exactly one parent module', () => {
  assert.throws(() => deriveRunOwner({ moduleFeature: 'bulk-export' }), TypeError);
  assert.throws(() => deriveRunOwner({ modules: ['customers', 'orders'], moduleFeature: 'x' }), TypeError);
});

test('normalizeRunOwner rejects a malformed owner instead of repairing it', () => {
  assert.equal(normalizeRunOwner(null), null);
  assert.equal(normalizeRunOwner('customers+orders'), 'customers+orders');
  for (const bad of ['Checkout', 'has space', 'trailing-', '-lead', 'a..b', 'a/b']) {
    assert.throws(() => normalizeRunOwner(bad), TypeError, bad);
  }
});

// ── naming ───────────────────────────────────────────────────────────────────────────────────────

test('formatRunIndex and parseRunFolderName round-trip the owner', () => {
  assert.equal(formatRunIndex(3, 'checkout'), 'checkout-run-003');
  assert.equal(formatRunIndex(3), 'run-003', 'unowned stays exactly as before');

  const p = parseRunFolderName('checkout-run-003__2026-10-04_17-23-43__UserStory__GuestCheckout');
  assert.equal(p.owner, 'checkout');
  assert.equal(p.index, 3);
  assert.equal(p.target, 'GuestCheckout');

  assert.equal(parseRunFolderName('customers+orders-run-001__2026-10-04_17-23-43__UserStory__X').owner, 'customers+orders');
  assert.equal(parseRunFolderName('customers.bulk-export-run-002__2026-10-04_17-23-43__Module__X').owner, 'customers.bulk-export');
  assert.equal(parseRunFolderName('dry-run-run-001__2026-10-04_17-23-43__Smoke__X').owner, 'dry-run',
    'an owner containing "-run" still parses');
  assert.equal(parseRunFolderName('run-006__2026-10-04_17-23-43__Smoke__X').owner, undefined);
});

test('nextRunIndex counts each owner separately', () => {
  const names = [
    'run-005__2026-09-01_11-41-40__UserStory__A',
    'checkout-run-001__2026-09-26_17-10-56__UserStory__B',
    'checkout-run-002__2026-09-30_17-25-03__UserStory__C',
    'orders-run-006__2026-10-04_18-30-48__Targeted__D',
  ];
  assert.equal(nextRunIndex(names, 'checkout'), 3);
  assert.equal(nextRunIndex(names, 'orders'), 7);
  assert.equal(nextRunIndex(names, 'inventory'), 1, 'a new owner starts at 1');
  assert.equal(nextRunIndex(names), 6, 'the unowned sequence ignores owned folders');
});

test('generateRunFolderName puts the owner in the name and uses its counter', () => {
  const name = generateRunFolderName(
    { scope: 'UserStory', target: 'Guest Checkout', owner: 'checkout' },
    { now: NOW, existingNames: ['checkout-run-002__x__y__z', 'run-009__x__y__z'] }
  );
  assert.equal(name, 'checkout-run-003__2026-10-08_10-00-00__UserStory__GuestCheckout');
});

// ── creation ─────────────────────────────────────────────────────────────────────────────────────

test('createRun names a module run after its module and records runOwner', () => {
  const { root, runsDir } = makeDataRoot();
  seedRun(runsDir, 'run-011__2026-10-04_17-23-43__UserStory__Old', {});

  const res = createRun(runsDir, {
    scope: 'Targeted', target: 'Checkout-Guest', now: NOW,
    extraRunJson: mod('checkout'),
  });
  assert.equal(res.folderName, 'checkout-run-001__2026-10-08_10-00-00__Targeted__Checkout-Guest');
  assert.equal(res.runJson.runOwner, 'checkout');
  assert.equal(res.runJson.index, 1);

  const second = createRun(runsDir, {
    scope: 'Targeted', target: 'Checkout-Member', now: NOW,
    extraRunJson: mod('checkout'),
  });
  assert.match(second.folderName, /^checkout-run-002__/);
  cleanup(root);
});

test('createRun names module and classic Feature runs after their module', () => {
  const { root, runsDir } = makeDataRoot();
  const a = createRun(runsDir, { scope: 'UserStory', target: 'X', now: NOW, extraRunJson: { modules: ['orders', 'customers'], moduleScope: 'multi' } });
  const b = createRun(runsDir, { scope: 'Module', target: 'Y', now: NOW, extraRunJson: { modules: ['customers'], moduleFeature: 'bulk-export' } });
  const c = createRun(runsDir, { scope: 'FullRun', target: 'Z', now: NOW });
  assert.match(a.folderName, /^customers\+orders-run-001__/);
  assert.match(b.folderName, /^customers\.bulk-export-run-001__/);
  assert.match(c.folderName, /^run-001__/, 'an unscoped run keeps the bare sequence');
  assert.equal(c.runJson.runOwner, null);
  cleanup(root);
});

test('listRuns orders by start time across owners, not by index', () => {
  const { root, runsDir } = makeDataRoot();
  seedRun(runsDir, 'checkout-run-009__2026-09-01_10-00-00__UserStory__Old', { startedTime: '2026-09-01T10:00:00Z' });
  seedRun(runsDir, 'orders-run-001__2026-10-01_10-00-00__Targeted__New', { startedTime: '2026-10-01T10:00:00Z' });
  const runs = listRuns(runsDir);
  assert.deepEqual(runs.map((r) => r.runOwner), ['orders', 'checkout']);
  assert.equal(runs[0].sortTime, undefined, 'the sort key is not part of the result');
  cleanup(root);
});

test('a refinement run stays in the prior run\'s sequence', () => {
  const { root, runsDir } = makeDataRoot();
  seedRun(runsDir, 'checkout-run-002__2026-09-30_17-25-03__UserStory__Flow', { ...mod('checkout'), runOwner: 'checkout' });
  const plan = planRefinement(runsDir, 'checkout-run-002__2026-09-30_17-25-03__UserStory__Flow', { now: NOW });
  assert.match(plan.newRunFolder, /^checkout-run-003__/);
  assert.equal(plan.owner, 'checkout');
  cleanup(root);
});

// ── renaming existing runs ───────────────────────────────────────────────────────────────────────

/** The merged state of three branches, in miniature. */
function seedMergedBranches(runsDir) {
  seedRun(runsDir, 'run-005__2026-09-01_11-41-40__UserStory__Base', {});
  seedRun(runsDir, 'run-006__2026-09-23_22-36-43__UserStory__ProfileUpdate', { startedTime: '2026-09-23T19:36:43Z' });
  seedRun(runsDir, 'run-007__2026-09-23_21-18-44__UserStory__Orders-Create', { startedTime: '2026-09-23T18:18:44Z', ...mod('orders') });
  seedRun(runsDir, 'run-006__2026-09-26_20-51-48__Targeted__Orders-Cancel', { startedTime: '2026-09-26T17:51:48Z', ...mod('orders') });
  seedRun(runsDir, 'run-007__2026-09-26_17-10-56__UserStory__CheckoutFlow', { startedTime: '2026-09-26T14:10:56Z', ...mod('checkout') });
  seedRun(runsDir, 'run-011__2026-10-04_17-23-43__UserStory__CheckoutExec', { startedTime: '2026-10-04T14:23:43Z', ...mod('checkout') });
}

test('planRunRenames numbers each owner chronologically and leaves unowned runs alone', () => {
  const { root, runsDir } = makeDataRoot();
  seedMergedBranches(runsDir);
  const before = fs.readdirSync(runsDir).sort();

  const plan = planRunRenames(runsDir);
  const map = Object.fromEntries(plan.renames.map((r) => [r.from, r.to]));
  assert.equal(map['run-007__2026-09-23_21-18-44__UserStory__Orders-Create'], 'orders-run-001__2026-09-23_21-18-44__UserStory__Orders-Create');
  assert.equal(map['run-006__2026-09-26_20-51-48__Targeted__Orders-Cancel'], 'orders-run-002__2026-09-26_20-51-48__Targeted__Orders-Cancel');
  assert.equal(map['run-007__2026-09-26_17-10-56__UserStory__CheckoutFlow'], 'checkout-run-001__2026-09-26_17-10-56__UserStory__CheckoutFlow');
  assert.equal(map['run-011__2026-10-04_17-23-43__UserStory__CheckoutExec'], 'checkout-run-002__2026-10-04_17-23-43__UserStory__CheckoutExec');
  assert.deepEqual(plan.unowned.map((u) => u.folderName).sort(), [
    'run-005__2026-09-01_11-41-40__UserStory__Base',
    'run-006__2026-09-23_22-36-43__UserStory__ProfileUpdate',
  ]);
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(fs.readdirSync(runsDir).sort(), before, 'planning writes nothing');
  cleanup(root);
});

test('--assign gives an unscoped classic run an owner; a bad assignment fails the plan', () => {
  const { root, runsDir } = makeDataRoot();
  seedMergedBranches(runsDir);
  const plan = planRunRenames(runsDir, { assign: { 'run-006__2026-09-23_22-36-43__UserStory__ProfileUpdate': 'customers+orders' } });
  const hit = plan.renames.find((r) => r.from.startsWith('run-006__2026-09-23_22'));
  assert.equal(hit.to, 'customers+orders-run-001__2026-09-23_22-36-43__UserStory__ProfileUpdate');
  assert.equal(hit.ownerSource, 'assigned');

  assert.equal(planRunRenames(runsDir, { assign: { 'no-such-run': 'customers' } }).errors.length, 1);
  assert.equal(planRunRenames(runsDir, { assign: { 'run-005__2026-09-01_11-41-40__UserStory__Base': 'Bad Owner' } }).errors.length, 1);
  cleanup(root);
});

test('applyRunRenames renames, rewrites references, moves the pointer, and keeps old names resolvable', () => {
  const { root, runsDir } = makeDataRoot();
  seedMergedBranches(runsDir);
  const oldExec = 'run-011__2026-10-04_17-23-43__UserStory__CheckoutExec';
  const newExec = 'checkout-run-002__2026-10-04_17-23-43__UserStory__CheckoutExec';
  const oldFlow = 'run-007__2026-09-26_17-10-56__UserStory__CheckoutFlow';

  // A registry entry and a lineage record cite the runs; a near-miss name must not be touched.
  fs.mkdirSync(path.join(root, 'modules'), { recursive: true });
  const registry = path.join(root, 'modules', 'modules.json');
  fs.writeFileSync(registry, JSON.stringify({
    lastRun: `runs/${oldExec}/manual_execution`,
    nearMiss: `${oldExec}__2`,
  }));
  fs.writeFileSync(path.join(runsDir, oldExec, 'metadata', 'lineage.json'), JSON.stringify({ inheritsFrom: oldFlow }));
  fs.writeFileSync(path.join(runsDir, oldExec, 'metadata', 'events.jsonl'), `{"run":"${oldExec}"}\n`);
  setActiveRun(runsDir, oldExec, { now: NOW });

  const plan = planRunRenames(runsDir);
  assert.throws(() => applyRunRenames(runsDir, plan, { now: NOW, approvedBy: '', reason: 'x' }), RenameRunsError);
  const res = applyRunRenames(runsDir, plan, { now: NOW, approvedBy: 'QA Lead', reason: 'per-owner numbering' });

  assert.equal(res.renamed.length, 4);
  assert.ok(fs.existsSync(path.join(runsDir, newExec)));
  assert.ok(!fs.existsSync(path.join(runsDir, oldExec)));

  const reg = readJson(registry);
  assert.equal(reg.lastRun, `runs/${newExec}/manual_execution`);
  assert.equal(reg.nearMiss, `${oldExec}__2`, 'a longer name that merely starts with the old one is untouched');
  assert.equal(readJson(path.join(runsDir, newExec, 'metadata', 'lineage.json')).inheritsFrom,
    'checkout-run-001__2026-09-26_17-10-56__UserStory__CheckoutFlow');
  assert.equal(fs.readFileSync(path.join(runsDir, newExec, 'metadata', 'events.jsonl'), 'utf8'),
    `{"run":"${newExec}"}\n`, 'JSON Lines event logs are rewritten too');

  const meta = readJson(path.join(runsDir, newExec, 'metadata', 'run.json'));
  assert.equal(meta.folderName, newExec);
  assert.equal(meta.index, 2);
  assert.equal(meta.runOwner, 'checkout');
  assert.equal(meta.renamedFrom[0].folderName, oldExec, 'history keeps the old name');
  assert.equal(meta.renamedFrom[0].approvedBy, 'QA Lead');

  const pointer = readActiveRun(runsDir);
  assert.equal(pointer.activeRun.folderName, newExec);
  assert.equal(pointer.activeRun.runOwner, 'checkout');
  assert.equal(pointer.activeRun.index, 2);

  assert.equal(resolveRunFolder(runsDir, oldExec), newExec, 'the old name still resolves');
  assert.ok(loadIndex(runsDir).some((e) => e.legacyName === oldExec && e.renamedTo === newExec));

  assert.deepEqual(planRunRenames(runsDir).renames, [], 're-planning after apply is a no-op');

  // Running the rewrite again (e.g. to pick up files added later) must not rewrite the history.
  rewriteReferences(root, res.renamed);
  assert.equal(readJson(path.join(runsDir, newExec, 'metadata', 'run.json')).renamedFrom[0].folderName, oldExec,
    'a repeated rewrite never turns "renamed from X" into "renamed from itself"');
  cleanup(root);
});

test('applyRunRenames refuses a plan with errors or one gone stale', () => {
  const { root, runsDir } = makeDataRoot();
  seedMergedBranches(runsDir);
  const bad = planRunRenames(runsDir, { assign: { 'no-such-run': 'customers' } });
  assert.throws(() => applyRunRenames(runsDir, bad, { now: NOW, approvedBy: 'QA Lead', reason: 'r' }), RenameRunsError);

  const plan = planRunRenames(runsDir);
  fs.rmSync(path.join(runsDir, plan.renames[0].from), { recursive: true });
  assert.throws(() => applyRunRenames(runsDir, plan, { now: NOW, approvedBy: 'QA Lead', reason: 'r' }), /no longer exists/);
  assert.ok(fs.existsSync(path.join(runsDir, plan.renames[1].from)), 'nothing renamed before the check failed');
  cleanup(root);
});
