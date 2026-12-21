'use strict';

// The Sheen Knowledge opt-in answer (platform_core/tools/mcp/README.md §3.0): recorded once per run by
// the first of Stages 1–3 to ask, read by the others, and never written over without a reason.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const rs = require('../runState');
const { createRun } = require('../createRun');

const CLI = path.resolve(__dirname, '..', 'cli.js');
const T0 = new Date('2026-12-09T09:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60000);
const WIKI = 'acme-shop-wiki';

function makeWorkspace() {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-source-'));
  const runsDir = path.join(dataRoot, 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const { folderName } = createRun(runsDir, { scope: 'Module', target: 'Login', now: T0, extraRunJson: { modules: ['login'], moduleScope: 'single' } });
  return { dataRoot, runsDir, folderName };
}
const cleanup = (ws) => fs.rmSync(ws.dataRoot, { recursive: true, force: true });
const runJson = (ws) => JSON.parse(fs.readFileSync(rs.runJsonPath(ws.runsDir, ws.folderName), 'utf8'));
const expectCode = (fn, code) => assert.throws(fn, (err) => err.code === code, `expected ${code}`);
const cli = (ws, ...args) => {
  const r = spawnSync(process.execPath, [CLI, 'state', 'knowledge-source', ...args, '--run', ws.folderName, '--runs-dir', ws.runsDir], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test('a new run has no answer, so the question is still to be asked', () => {
  const ws = makeWorkspace();
  try {
    assert.equal(rs.readRunState(ws.runsDir, ws.folderName).knowledgeSource, null);
  } finally { cleanup(ws); }
});

test('a Yes records the wiki, the stage that asked, and the human who answered', () => {
  const ws = makeWorkspace();
  try {
    rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { use: 'yes', wiki: WIKI, stageId: '1', by: 'QA Lead', now: at(1) });
    const ks = runJson(ws).knowledgeSource;
    assert.deepEqual(
      { server: ks.server, use: ks.use, wiki: ks.wiki, askedAtStage: ks.askedAtStage, decidedBy: ks.decidedBy, history: ks.history },
      { server: 'sheen-knowledge', use: true, wiki: WIKI, askedAtStage: '1', decidedBy: 'QA Lead', history: [] }
    );
    assert.equal(ks.decidedAt, at(1).toISOString());
    assert.deepEqual(rs.readRunState(ws.runsDir, ws.folderName).knowledgeSource, ks);
  } finally { cleanup(ws); }
});

test('a No names no wiki', () => {
  const ws = makeWorkspace();
  try {
    rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { use: 'no', stageId: '1', by: 'QA Lead', now: at(1) });
    assert.equal(runJson(ws).knowledgeSource.use, false);
    assert.equal(runJson(ws).knowledgeSource.wiki, null);
    expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { use: 'no', wiki: WIKI, stageId: '1', by: 'QA Lead', reason: 'r', now: at(2) }), 'INVALID_ARGUMENT');
  } finally { cleanup(ws); }
});

test('the answer is refused when it is incomplete or not a human decision', () => {
  const ws = makeWorkspace();
  try {
    const base = { use: 'yes', wiki: WIKI, stageId: '1', by: 'QA Lead', now: at(1) };
    expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { ...base, wiki: undefined }), 'MISSING_FIELD');
    expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { ...base, wiki: 'two words' }), 'INVALID_ARGUMENT');
    expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { ...base, use: 'maybe' }), 'INVALID_ARGUMENT');
    expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { ...base, stageId: undefined }), 'MISSING_FIELD');
    expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { ...base, by: undefined }), 'MISSING_FIELD');
    expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { ...base, by: 'Claude' }), 'INVALID_APPROVER');
    expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { ...base, now: undefined }), 'INVALID_ARGUMENT');
    assert.equal(runJson(ws).knowledgeSource, undefined, 'nothing is recorded by a refused call');
  } finally { cleanup(ws); }
});

test('only Stages 1, 2 and 3 ask the question', () => {
  const ws = makeWorkspace();
  try {
    for (const stageId of ['2', '3']) {
      const w = makeWorkspace();
      try { rs.recordKnowledgeSource(w.runsDir, w.folderName, { use: 'no', stageId, by: 'QA Lead', now: at(1) }); } finally { cleanup(w); }
    }
    for (const stageId of ['4M', '4A', '5A', '5H', '6A']) {
      expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { use: 'no', stageId, by: 'QA Lead', now: at(1) }), 'INVALID_ARGUMENT');
    }
    expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { use: 'no', stageId: '9', by: 'QA Lead', now: at(1) }), 'UNKNOWN_STAGE');
  } finally { cleanup(ws); }
});

test('a change of mind needs a reason and keeps the earlier answer in history', () => {
  const ws = makeWorkspace();
  try {
    rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { use: 'yes', wiki: WIKI, stageId: '1', by: 'QA Lead', now: at(1) });
    expectCode(() => rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { use: 'no', stageId: '2', by: 'QA Lead', now: at(2) }), 'MISSING_FIELD');
    rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { use: 'no', stageId: '2', by: 'QA Lead', reason: 'server unavailable', now: at(3) });
    const ks = runJson(ws).knowledgeSource;
    assert.equal(ks.use, false);
    assert.equal(ks.reason, 'server unavailable');
    assert.equal(ks.history.length, 1);
    assert.equal(ks.history[0].use, true);
    assert.equal(ks.history[0].wiki, WIKI);
    assert.equal(ks.history[0].history, undefined, 'history is flat, never nested');
  } finally { cleanup(ws); }
});

test('the answer belongs to its run: a second run starts unanswered', () => {
  const ws = makeWorkspace();
  try {
    rs.recordKnowledgeSource(ws.runsDir, ws.folderName, { use: 'yes', wiki: WIKI, stageId: '1', by: 'QA Lead', now: at(1) });
    const { folderName: second } = createRun(ws.runsDir, { scope: 'Module', target: 'Login', now: at(60), extraRunJson: { modules: ['login'], moduleScope: 'single' } });
    assert.notEqual(second, ws.folderName);
    assert.equal(rs.readRunState(ws.runsDir, second).knowledgeSource, null);
  } finally { cleanup(ws); }
});

test('CLI: the read form exits 3 until the question is answered, then 0', () => {
  const ws = makeWorkspace();
  try {
    const before = cli(ws, '--json');
    assert.equal(before.code, 3, before.err);
    assert.equal(JSON.parse(before.out).knowledgeSource, null);

    const rec = cli(ws, '--use', 'yes', '--wiki', WIKI, '--stage', '1', '--by', 'QA Lead');
    assert.equal(rec.code, 0, rec.err);
    assert.match(rec.out, /Knowledge source: Sheen Knowledge Yes — wiki acme-shop-wiki/);

    const after = cli(ws, '--json');
    assert.equal(after.code, 0, after.err);
    assert.equal(JSON.parse(after.out).knowledgeSource.wiki, WIKI);
    assert.match(cli(ws).out, /answered by QA Lead at Stage 1/);
  } finally { cleanup(ws); }
});

test('CLI: an invalid answer is refused and records nothing', () => {
  const ws = makeWorkspace();
  try {
    const bad = cli(ws, '--use', 'yes', '--stage', '1', '--by', 'QA Lead');
    assert.notEqual(bad.code, 0);
    assert.match(bad.err, /MISSING_FIELD|requires `wiki`/);
    assert.equal(cli(ws).code, 3);
  } finally { cleanup(ws); }
});
