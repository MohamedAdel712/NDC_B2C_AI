'use strict';

// The governed texts that tell a model and a human how automatic synchronization works must say what the code does.
// These are contract tests on prose, like stageContract.test.js: the rules are followed by a model, so the words are the contract.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { parseSyncStatus } = require('../readiness');
const registry = require('../registry');

const TOOL_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(TOOL_ROOT, ...p), 'utf8');
const pc = () => read('.claude', 'skills', 'project-context-skill', 'SKILL.md');
const ex = () => read('.claude', 'skills', 'explorer-skill', 'SKILL.md');
const tpl = () => read('platform_core', 'templates', 'stage_1_context', 'ProjectContext.md');
const lf = (s) => s.replace(/\r\n/g, '\n');

test('Stage 1 Rule 16: the platform synchronizes; the skill reads the pinned snapshot and records the sync status', () => {
  const t = lf(pc());
  const i = t.indexOf('\n16. **Knowledge synchronization is done by the platform');
  assert.ok(i > 0, 'Rule 16 is present as its own rule');
  const rule = t.slice(i, t.indexOf('\n# 8. Expected Artifacts', i));
  for (const must of [
    'This skill never runs a command that synchronizes, registers, approves or removes a source',
    '**Every Rule 15 query, search and read passes `--run <run folder>`**',
    '`snapshot.pinned` is `false` is not evidence for this stage',
    '`SNAPSHOT_PIN_UNAVAILABLE` or `RUN_SYNC_MISSING`',
    '`#### Sync status`',
    '`current`, `updated`, `initialized`, `stale-fallback`, `unavailable`, `skipped-not-approved`, `skipped-approval-stale` or `unsupported-type`',
    'labelled **potentially outdated**',
    'never an Open Question',
    'only a named human reopening Stage 1 with `--refresh-knowledge` selects one',
    '`KNOWLEDGE_NOT_READY`',
    'nothing is migrated and its reads stay unpinned',
  ]) assert.ok(rule.includes(must), `Rule 16 says: ${must}`);
  assert.equal(/knowledge_source\/cli\.js`?\s+`?(sync|sync-all)\b/.test(t), false, 'no invocation of a synchronizing command is shown');
  assert.ok(t.includes('`sync-all` is not available to this skill either'));
});

test('Rule 15 and the human-only sentence are exactly as they were; Rule 16 is added beside them, not inside them', () => {
  const t = lf(pc());
  assert.ok(t.includes('Never `register`, `approve`, `unregister`, `sync` or `validate-access` — those are a human\'s actions.'));
  assert.ok(t.includes('\n15. **External knowledge is supporting context, never scope or requirement.**'));
  assert.ok(t.indexOf('\n15. **External') < t.indexOf('\n16. **Knowledge synchronization'));
  assert.equal(t.split('\n16. **Knowledge synchronization').length, 2);
});

test('Stage 2 Rule 36: look-ups read the run\'s pinned snapshot and never start a synchronization', () => {
  const t = lf(ex());
  const i = t.indexOf('\n36. **Knowledge look-ups read the run\'s pinned snapshot.**');
  assert.ok(i > 0);
  const rule = t.slice(i, t.indexOf('\n# 12. Expected Artifacts', i));
  for (const must of ['passes `--run <run folder>`', 'never a newer one', 'this stage never starts one', '`snapshot.pinned` is `false`', 'A missing, unavailable or unpinned source never blocks this stage']) assert.ok(rule.includes(must), must);
  assert.ok(t.includes('**External knowledge never decides an outcome.**'));
});

test('the Project Context template carries a Sync status table the approval check can parse, before the query table', () => {
  const t = lf(tpl());
  assert.ok(t.indexOf('#### Sync status') > t.indexOf('Retrieval record'));
  assert.ok(t.indexOf('#### Sync status') < t.indexOf('| Source | Query | Aimed at | Result | Items returned |'));
  assert.ok(t.includes('| Source | Sync status | Knowledge commit | Note |'));
  // A rendered example of the template's own table parses to exactly the rows written.
  const rendered = '### 9.5 Retrieval record\n\n#### Sync status\n\n| Source | Sync status | Knowledge commit | Note |\n|---|---|---|---|\n| `wiki` | updated | `0123456789ab` | — |\n| ghost | unavailable | — | SOURCE_UNAVAILABLE |\n\n#### Queries\n\n| Source | Query |\n';
  const rows = parseSyncStatus(rendered);
  assert.deepEqual([...rows.entries()], [['wiki', { status: 'updated', commit: '0123456789ab' }], ['ghost', { status: 'unavailable', commit: null }]]);
  assert.equal(parseSyncStatus(t).size, 0, 'the template\'s own placeholder row is not a source');
  assert.equal(parseSyncStatus('# no table here\n'), null);
});

test('pipeline.md §10.7, the README and the CHANGELOG describe the same lifecycle the code has', () => {
  const p = lf(read('workflows_and_pipelines', 'pipeline', 'pipeline.md'));
  const at = p.indexOf('**Automatic synchronization and run-scoped snapshots**');
  assert.ok(at > p.indexOf('### 10.7 Skill read/write map') && at < p.indexOf('### 10.8 Shared Execution Knowledge Bases'));
  const para = p.slice(at, p.indexOf('### 10.8', at));
  for (const must of ['**approved** source', '`state start 1`', '`SNAPSHOT_PIN_UNAVAILABLE`', '`stale-fallback`', '`unavailable`', 'neither blocks Stage 1', '`state reopen 1 --refresh-knowledge`', 'No stage runs `sync` or `sync-all`', 'source definitions, approvals and fingerprints are unchanged', 'is not migrated', 'nothing — no run, pin history or cited artifact']) assert.ok(para.includes(must), must);
  const readme = lf(read('platform_core', 'tools', 'knowledge_source', 'README.md'));
  for (const must of ['## Automatic synchronization and run-scoped snapshots', 'only `git-markdown` exists', '`KNOWLEDGE_NOT_READY`', '`SNAPSHOT_PIN_UNAVAILABLE`', 'never moved, rewritten or deleted', 'sync-all']) assert.ok(readme.includes(must), must);
  assert.ok(read('docs', 'CHANGELOG.md').includes('External Knowledge Sources — optional, human-approved, run-pinned documentation context'));
});

test('no other skill mentions the synchronization lifecycle, and only git-markdown is a registered source type', () => {
  const skills = path.join(TOOL_ROOT, '.claude', 'skills');
  for (const n of fs.readdirSync(skills).filter((d) => fs.existsSync(path.join(skills, d, 'SKILL.md')))) {
    const text = fs.readFileSync(path.join(skills, n, 'SKILL.md'), 'utf8');
    if (!['project-context-skill', 'explorer-skill'].includes(n)) assert.equal(/sync-all|knowledge_sync\.json/.test(text), false, `${n} does not mention the synchronization lifecycle`);
  }
  assert.deepEqual([...registry.SOURCE_TYPES], ['git-markdown']);
  assert.match(read('platform_core', 'tools', 'run_manager', 'cli.js'), /state reopen <stage> --by "<name>" --reason "\.\.\." \[--refresh-knowledge\]/);
});
