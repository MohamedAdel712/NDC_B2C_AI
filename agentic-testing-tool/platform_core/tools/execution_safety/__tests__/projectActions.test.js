// Project-declared actions (`actionDefinitions`) — the platform's vocabulary is domain-neutral, and a
// project names its own high-risk verbs in its policy. These tests pin three guarantees:
//   1. the built-in vocabulary names no business domain;
//   2. a declared action inherits its category's protections, and can carry its own rules;
//   3. nothing is weakened — an undeclared verb is never Allowed, and a write cannot pose as a read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const schema = require('../schema');
const { evaluate } = require('../evaluator');
const { createAuthorization } = require('../authorizations');

const ENV = 'Staging';

function policy(extra = {}) {
  return {
    policyId: 'project-actions-fixture',
    policyVersion: 1,
    environment: ENV,
    actionDefinitions: {
      PLACE_ORDER: { category: 'transaction', description: 'Submit an order for fulfilment' },
      ISSUE_GIFT_CARD: { category: 'financial' },
      RESEND_RECEIPT: { category: 'notification' },
      EXPORT_LEDGER: { category: 'read', readOnly: true },
    },
    defaults: { '*': 'Forbidden' },
    categories: {
      read: { '*': 'Allowed' },
      mutation: { SelfCreated: 'Allowed', DedicatedTestData: 'Allowed', Shared: 'Approval Required', Unknown: 'Approval Required' },
      notification: { '*': 'Approval Required' },
      transaction: { '*': { decision: 'Forbidden', absolute: true } },
      financial: { '*': { decision: 'Forbidden', absolute: true } },
      privileged: { '*': { decision: 'Forbidden', absolute: true } },
    },
    ...extra,
  };
}
const decide = (p, action, ownership = 'SelfCreated', more = {}) => evaluate({ policy: p, action, ownership, environment: ENV, ...more });

test('the built-in vocabulary names no business domain', () => {
  for (const term of ['BOOK', 'HOLD', 'TICKET', 'VOID', 'CANCEL_BOOKING']) {
    assert.ok(!schema.ACTIONS.includes(term), `${term} is not a built-in action`);
  }
  assert.ok(!Object.keys(schema.ACTION_CATEGORIES).includes('booking'), 'no booking category');
  assert.deepEqual(schema.ACTION_CATEGORIES.transaction, ['COMMIT_TRANSACTION', 'CANCEL_TRANSACTION']);
});

test('a declared action is recognised, joins its category and inherits its protections', () => {
  const p = policy();
  assert.deepEqual(schema.validatePolicy(p).problems, []);
  assert.deepEqual(schema.normalizeAction('place order', p), { action: 'PLACE_ORDER', recognised: true });
  const order = decide(p, 'PLACE_ORDER');
  assert.equal(order.category, 'transaction');
  assert.equal(order.mutating, true);
  assert.equal(order.decision, 'Forbidden');
  assert.equal(order.absolute, true, 'the category prohibition is absolute, so no authorization lifts it');
  assert.equal(decide(p, 'ISSUE_GIFT_CARD').decision, 'Forbidden');
  assert.equal(decide(p, 'RESEND_RECEIPT', 'Shared').decision, 'Approval Required');
});

test('a declared read-only action is non-mutating; every other declared action mutates', () => {
  const p = policy();
  const ledger = decide(p, 'EXPORT_LEDGER', 'Shared');
  assert.equal(ledger.mutating, false);
  assert.equal(ledger.decision, 'Allowed');
  assert.equal(schema.isMutating('PLACE_ORDER', p), true);
  assert.equal(schema.isMutating('RESEND_RECEIPT', p), true);
});

test('a declared action can carry its own rules at global, module and entity scope', () => {
  const p = policy({
    categories: { ...policy().categories, transaction: { '*': 'Forbidden' } },
    actions: { PLACE_ORDER: { DedicatedTestData: 'Approval Required' } },
    modules: { checkout: { actions: { PLACE_ORDER: { SelfCreated: 'Approval Required' } } } },
  });
  assert.deepEqual(schema.validatePolicy(p).problems, []);
  assert.equal(decide(p, 'PLACE_ORDER', 'DedicatedTestData').decision, 'Approval Required');
  assert.equal(decide(p, 'PLACE_ORDER', 'SelfCreated', { module: 'checkout' }).decision, 'Approval Required');
  assert.equal(decide(p, 'PLACE_ORDER', 'Shared').decision, 'Forbidden', 'the category rule still covers every other ownership');
});

test('an undeclared verb is never Allowed — at most Approval Required, and Forbidden stays Forbidden', () => {
  const p = policy();
  // OTHER_MUTATION on SelfCreated data is Allowed in this policy. A domain verb the policy never
  // declared must not ride that permission.
  const plain = decide(p, 'OTHER_MUTATION');
  assert.equal(plain.decision, 'Allowed');
  const undeclared = decide(p, 'BOOK');
  assert.equal(undeclared.action, 'OTHER_MUTATION');
  assert.equal(undeclared.decision, 'Approval Required');
  assert.match(undeclared.reason, /not declared in this policy's actionDefinitions/);
  assert.ok(undeclared.warnings.some((w) => /Unrecognised action "BOOK"/.test(w)));
  // A stricter decision is never relaxed.
  const strict = policy({ actions: { OTHER_MUTATION: { '*': 'Forbidden' } } });
  assert.equal(decide(strict, 'BOOK').decision, 'Forbidden');
  // Only a named human's run-scoped authorization can let it through.
  const auth = createAuthorization({
    runId: 'run-001', action: 'BOOK', ownership: 'SelfCreated', environment: ENV, module: 'checkout',
    approvedAt: '2026-10-21T10:00:00Z', approvedBy: 'QA Lead', policy: p,
  });
  const lifted = decide(p, 'BOOK', 'SelfCreated', { module: 'checkout', runId: 'run-001', authorizations: [auth] });
  assert.equal(lifted.decision, 'Allowed');
  assert.equal(lifted.satisfiedBy.approvedBy, 'QA Lead');
});

test('an authorization for a declared action is recorded under that action and matches it', () => {
  const p = policy({ categories: { ...policy().categories, transaction: { '*': 'Approval Required' } } });
  const auth = createAuthorization({
    runId: 'run-002', action: 'place_order', ownership: 'DedicatedTestData', environment: ENV, module: 'checkout',
    approvedAt: '2026-10-21T10:00:00Z', approvedBy: 'QA Lead', policy: p,
  });
  assert.equal(auth.action, 'PLACE_ORDER');
  const r = decide(p, 'PLACE_ORDER', 'DedicatedTestData', { module: 'checkout', runId: 'run-002', authorizations: [auth] });
  assert.equal(r.decision, 'Allowed');
  assert.equal(decide(p, 'PLACE_ORDER', 'DedicatedTestData', { module: 'checkout', runId: 'run-003', authorizations: [auth] }).decision,
    'Approval Required', 'it carries to no other run');
});

test('validation refuses a malformed or unsafe action definition', () => {
  const problemsFor = (defs, extra = {}) => schema.validatePolicy(policy({ actionDefinitions: defs, ...extra })).problems.join('\n');
  assert.match(problemsFor({ DELETE: { category: 'read', readOnly: true } }), /built-in action and cannot be redefined/);
  assert.match(problemsFor({ 'place-order': { category: 'transaction' } }), /UPPER_SNAKE_CASE/);
  assert.match(problemsFor({ PLACE_ORDER: { category: 'booking' } }), /not a category/);
  assert.match(problemsFor({ PLACE_ORDER: 'transaction' }), /expected an object/);
  assert.match(problemsFor({ PLACE_ORDER: { category: 'transaction', risk: 'high' } }), /unsupported key "risk"/);
  assert.match(problemsFor({ ARCHIVE_ORDER: { category: 'read' } }), /State "readOnly": true/);
  assert.match(problemsFor({ PLACE_ORDER: { category: 'transaction', readOnly: true } }), /only valid in a read category/);
  assert.match(problemsFor({}, { actions: { BOOK: { '*': 'Allowed' } } }), /"BOOK" is not an action[\s\S]*declare it under actionDefinitions/);
  // An invalid definition is not silently half-applied: the action stays unrecognised.
  const bad = policy({ actionDefinitions: { ARCHIVE_ORDER: { category: 'read' } } });
  assert.equal(schema.normalizeAction('ARCHIVE_ORDER', bad).recognised, false);
  assert.equal(schema.isMutating('ARCHIVE_ORDER', bad), true);
});

test('the CLI validates a policy with declared actions, evaluates them, and lists them in the summary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-project-actions-'));
  try {
    const file = path.join(dir, 'policy.json');
    fs.writeFileSync(file, JSON.stringify(policy()));
    const cli = (args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'cli.js'), ...args, '--file', file], { encoding: 'utf8' });
    assert.equal(cli(['validate']).status, 0);
    const forbidden = cli(['evaluate', '--action', 'PLACE_ORDER', '--ownership', 'SelfCreated', '--environment', ENV]);
    assert.equal(forbidden.status, 3, forbidden.stdout + forbidden.stderr);
    const undeclared = cli(['evaluate', '--action', 'BOOK', '--ownership', 'SelfCreated', '--environment', ENV]);
    assert.equal(undeclared.status, 2, undeclared.stdout + undeclared.stderr);
    const summary = cli(['summary', '--json']);
    const rows = JSON.parse(summary.stdout).rows.map((r) => `${r.action}:${r.decision}`);
    assert.ok(rows.includes('PLACE_ORDER:Forbidden'), rows.join(', '));
    assert.ok(rows.includes('EXPORT_LEDGER:Allowed'), rows.join(', '));
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
