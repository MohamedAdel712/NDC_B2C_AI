// Execution Safety — the preflight.
//
// WHY A PREFLIGHT EXISTS AT ALL
// Evaluating each action as it comes up is correct but arrives too late to be useful to a human:
// by the time the twelfth approval prompt appears, the run is half-executed and the reviewer has
// no idea what is still ahead. The preflight answers, BEFORE anything runs and while nothing has
// changed:
//
//     What is this run's mutation footprint, and what will it need me to approve?
//
// It is strictly non-mutating. It reads a planned-operation list, evaluates each against the
// policy, groups identical scopes, and returns counts. It touches no browser and no application.
//
// GROUPING IS THE POINT. Twelve `UPDATE / Shared / customer` operations are ONE policy question, not
// twelve, so they become one row and one approval (§15, §27). Grouping is by the exact axes the
// policy decides on — (module, entity, action, ownership) — never by anything looser, because
// merging two scopes that resolve differently would hide a `Forbidden` inside an approved batch.

'use strict';

const { evaluate } = require('./evaluator');

/** The group key. Exactly the axes a decision depends on, so a group has exactly one decision. */
function groupKey(op) {
  return [op.module || '', op.entity || '', op.action, op.ownership].join('\x00');
}

/**
 * Evaluates a planned operation list and returns a grouped, non-mutating footprint.
 *
 * @param {object} opts
 * @param {object}   opts.policy
 * @param {object[]} opts.operations   [{action, ownership, module?, entity?, testCaseId?, targetId?}]
 * @param {string}   [opts.runId]
 * @param {object[]} [opts.authorizations]
 * @param {string}   [opts.environment]
 * @returns {object} the preflight result
 */
function preflight({ policy, operations, runId, authorizations, environment }) {
  const groups = new Map();
  const warnings = [];

  for (const op of (operations || [])) {
    const result = evaluate({
      policy,
      action: op.action,
      ownership: op.ownership,
      module: op.module,
      entity: op.entity,
      environment: environment || op.environment,
      runId,
      authorizations,
    });
    const key = groupKey(result);
    if (!groups.has(key)) {
      groups.set(key, {
        module: result.module,
        entity: result.entity,
        action: result.action,
        ownership: result.ownership,
        category: result.category,
        mutating: result.mutating,
        decision: result.decision,
        matchedRule: result.matchedRule,
        reason: result.reason,
        absolute: result.absolute,
        cleanupRequired: result.cleanupRequired,
        satisfiedBy: result.satisfiedBy,
        occurrences: 0,
        testCaseIds: [],
        warnings: result.warnings,
      });
    }
    const g = groups.get(key);
    g.occurrences += 1;
    if (op.testCaseId && !g.testCaseIds.includes(op.testCaseId)) g.testCaseIds.push(op.testCaseId);
    for (const w of result.warnings) if (!warnings.includes(w)) warnings.push(w);
  }

  const rows = [...groups.values()].sort((a, b) => {
    const order = { Forbidden: 0, 'Approval Required': 1, Allowed: 2 };
    if (order[a.decision] !== order[b.decision]) return order[a.decision] - order[b.decision];
    return b.occurrences - a.occurrences;
  });

  const totals = {
    operations: (operations || []).length,
    groups: rows.length,
    allowed: rows.filter((r) => r.decision === 'Allowed').reduce((n, r) => n + r.occurrences, 0),
    approvalRequired: rows.filter((r) => r.decision === 'Approval Required').reduce((n, r) => n + r.occurrences, 0),
    forbidden: rows.filter((r) => r.decision === 'Forbidden').reduce((n, r) => n + r.occurrences, 0),
    mutating: rows.filter((r) => r.mutating).reduce((n, r) => n + r.occurrences, 0),
    cleanupRequired: rows.filter((r) => r.cleanupRequired).reduce((n, r) => n + r.occurrences, 0),
    preAuthorized: rows.filter((r) => r.satisfiedBy).reduce((n, r) => n + r.occurrences, 0),
  };

  return {
    runId: runId || null,
    environment: policy.environment,
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    groups: rows,
    totals,
    /** Groups still needing a human answer. One question each — never one per test case. */
    pendingApprovals: rows.filter((r) => r.decision === 'Approval Required'),
    blocked: rows.filter((r) => r.decision === 'Forbidden'),
    warnings,
  };
}

/**
 * Renders the preflight as the plain-text report a human reads before authorizing anything.
 * Zero-occurrence high-risk classes are listed explicitly: "PAYMENT: 0 occurrences" is a finding,
 * and omitting it would leave the reader unable to tell "none planned" from "not checked".
 */
function renderPreflight(result, { policyHash, notableEmpty = ['PAYMENT', 'COMMIT_TRANSACTION', 'CANCEL_TRANSACTION', 'REFUND', 'DELETE'] } = {}) {
  const lines = [
    'Execution Safety Preflight',
    '',
    `Run:          ${result.runId || '(not set)'}`,
    `Environment:  ${result.environment}`,
    `Policy:       ${result.policyId} v${result.policyVersion}${policyHash ? ` (${policyHash})` : ''}`,
    '',
    'Planned operations:',
    '',
  ];

  if (!result.groups.length) {
    lines.push('  (none — no operations were supplied to evaluate)', '');
  }

  for (const g of result.groups) {
    const scope = [g.action, g.module || 'platform-wide', g.ownership].join(' / ');
    lines.push(`${scope}`);
    lines.push(`  ${g.occurrences} occurrence${g.occurrences === 1 ? '' : 's'}`
      + `${g.testCaseIds.length ? ` — ${g.testCaseIds.slice(0, 6).join(', ')}${g.testCaseIds.length > 6 ? `, +${g.testCaseIds.length - 6} more` : ''}` : ''}`);
    lines.push(`  Decision: ${g.decision}${g.absolute ? ' (absolute)' : ''}${g.satisfiedBy ? ' — pre-authorized for this run' : ''}`);
    lines.push(`  Rule:     ${g.matchedRule}`);
    if (g.cleanupRequired) lines.push('  Cleanup:  required');
    lines.push('');
  }

  const present = new Set(result.groups.map((g) => g.action));
  const absent = notableEmpty.filter((a) => !present.has(a));
  if (absent.length) {
    for (const a of absent) lines.push(`${a}`, '  0 occurrences', '');
  }

  lines.push(
    'Totals',
    `  Operations planned:        ${result.totals.operations}`,
    `  Mutating:                  ${result.totals.mutating}`,
    `  Allowed:                   ${result.totals.allowed}`,
    `  Approval Required:         ${result.totals.approvalRequired}`,
    `  Already authorized:        ${result.totals.preAuthorized}`,
    `  Forbidden:                 ${result.totals.forbidden}`,
    `  Cleanup-required actions:  ${result.totals.cleanupRequired}`,
    '',
  );

  if (result.pendingApprovals.length) {
    lines.push(`${result.pendingApprovals.length} authorization question${result.pendingApprovals.length === 1 ? '' : 's'} to answer before execution:`, '');
    for (const g of result.pendingApprovals) {
      lines.push(`  - Allow ${g.action} of ${g.ownership} ${g.module ? `${g.module} ` : ''}records for this run? `
        + `(${g.occurrences} operation${g.occurrences === 1 ? '' : 's'})`);
    }
    lines.push('');
  }

  if (result.blocked.length) {
    lines.push('Blocked by policy — these will NOT execute, and no approval can change that:', '');
    for (const g of result.blocked) {
      lines.push(`  - ${g.action} / ${g.module || 'platform-wide'} / ${g.ownership} — ${g.reason}`);
    }
    lines.push('');
  }

  if (result.warnings.length) {
    lines.push('Warnings:', '');
    for (const w of result.warnings) lines.push(`  ! ${w}`);
    lines.push('');
  }

  lines.push('No operation was executed. This preflight is read-only.', '');
  return lines.join('\n');
}

/** Renders the preflight as the run-metadata artifact (`SafetyPreflight.md`). */
function renderPreflightDoc(result, { policyHash, now } = {}) {
  const ts = (now instanceof Date ? now : new Date()).toISOString();
  return [
    `# Execution Safety Preflight — ${result.runId || '(no run)'}`,
    '',
    '> Produced before execution, from the run\'s planned operations. **Non-mutating** — evaluating a',
    '> policy touches nothing in the application under test.',
    '>',
    '> A `Forbidden` row here is a policy decision, not a test result and not an Application Failure.',
    '> The affected cases are recorded by the executing stage as `Skipped`, reason',
    '> `Execution Safety Policy`, and still appear in every total.',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Run | \`${result.runId || '—'}\` |`,
    `| Environment | ${result.environment} |`,
    `| Policy | \`${result.policyId}\` v${result.policyVersion} |`,
    `| Policy hash | \`${policyHash || '—'}\` |`,
    `| Generated | ${ts} |`,
    '',
    '## 1. Mutation Footprint',
    '',
    '| Action | Module | Ownership | Occurrences | Decision | Matched Rule | Cleanup |',
    '|---|---|---|---|---|---|---|',
    ...(result.groups.length
      ? result.groups.map((g) => `| ${g.action} | ${g.module || '—'} | ${g.ownership} | ${g.occurrences} `
        + `| ${g.decision}${g.absolute ? ' (absolute)' : ''} | \`${g.matchedRule}\` | ${g.cleanupRequired ? 'Required' : '—'} |`)
      : ['| — | — | — | 0 | — | — | — |']),
    '',
    '## 2. Totals',
    '',
    '| Metric | Count |',
    '|---|---|',
    `| Operations planned | ${result.totals.operations} |`,
    `| Mutating | ${result.totals.mutating} |`,
    `| Allowed | ${result.totals.allowed} |`,
    `| Approval Required | ${result.totals.approvalRequired} |`,
    `| Already authorized for this run | ${result.totals.preAuthorized} |`,
    `| Forbidden | ${result.totals.forbidden} |`,
    `| Cleanup-required actions | ${result.totals.cleanupRequired} |`,
    '',
    '## 3. Authorization Questions',
    '',
    ...(result.pendingApprovals.length
      ? result.pendingApprovals.map((g) => `- Allow **${g.action}** of **${g.ownership}** `
        + `${g.module ? `**${g.module}** ` : ''}records for this run? (${g.occurrences} operations, `
        + `${g.testCaseIds.length} test case${g.testCaseIds.length === 1 ? '' : 's'})`)
      : ['None. Nothing in this run\'s plan requires a scoped authorization.']),
    '',
    '## 4. Blocked by Policy',
    '',
    ...(result.blocked.length
      ? result.blocked.map((g) => `- **${g.action} / ${g.module || 'platform-wide'} / ${g.ownership}** — ${g.reason}`)
      : ['None.']),
    '',
    ...(result.warnings.length ? ['## 5. Warnings', '', ...result.warnings.map((w) => `- ${w}`), ''] : []),
  ].join('\n');
}

module.exports = { preflight, renderPreflight, renderPreflightDoc, groupKey };
