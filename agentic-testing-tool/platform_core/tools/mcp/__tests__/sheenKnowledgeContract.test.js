'use strict';

// Pins the Sheen Knowledge MCP contract (platform_core/tools/mcp/README.md §3) across the files that
// carry it: each user connects the server with `claude mcp add` (the token-free .mcp.json headersHelper
// entry is the alternative), never a token in a committed file; only Stages 1–3 use it, each of them
// checks the run's opt-in answer before calling a tool and checks the connection with list_wikis, never
// asking for the token in chat; and the templates keep wiki facts out of the matrix rows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n?/g, '\n');
const skill = (name) => read(`.claude/skills/${name}/SKILL.md`);

const QUESTION = 'Use Sheen Knowledge MCP as an additional knowledge base for this run?';
const CONSUMERS = { 'project-context-skill': { stage: '1', section: '15' }, 'explorer-skill': { stage: '2', section: '27' }, 'test-design-skill': { stage: '3', section: '26' } };
const NON_CONSUMERS = ['manual-execution-skill', 'automation-skill', 'automation-execution-skill', 'self-healing-skill', 'reporting-skill'];

test('.mcp.json, if it registers the server, uses the headersHelper, never a token', () => {
  // Each user registers sheen-knowledge with `claude mcp add` (README §3.9); a .mcp.json entry is optional.
  const mcp = JSON.parse(read('.mcp.json'));
  const entry = mcp.mcpServers['sheen-knowledge'];
  if (!entry) return;
  assert.equal(entry.type, 'http');
  assert.match(entry.url, /^https:\/\//);
  assert.equal(entry.headersHelper, 'node platform_core/tools/mcp/sheen_token/headers.js', 'each user\'s token is read from the git-ignored token file');
  assert.equal(entry.headers, undefined, 'no static Authorization header');
  assert.ok(fs.existsSync(path.join(ROOT, 'platform_core/tools/mcp/sheen_token/headers.js')));
});

test('the token file is git-ignored in this repository', () => {
  assert.match(read('.gitignore'), /^sheen-knowledge\.local\.json$/m);
});

test('no committed config file carries a bearer token', () => {
  for (const rel of ['.mcp.json', 'platform.config.json']) {
    if (!fs.existsSync(path.join(ROOT, rel))) continue;
    const text = read(rel);
    assert.ok(!/Bearer\s+[A-Za-z0-9._-]{12,}/.test(text), `${rel} must not carry a bearer token`);
    assert.ok(!/sheen_pat_/i.test(text), `${rel} must not carry a Sheen token`);
  }
  if (fs.existsSync(path.join(ROOT, 'platform.config.json'))) {
    assert.ok(!/sheen-apps\./i.test(read('platform.config.json')), 'platform.config.json must not name the Sheen Knowledge endpoint');
  }
});

test('the connection check: list_wikis proves the token; it is never asked for in chat, never echoed', () => {
  const readme = read('platform_core/tools/mcp/README.md');
  assert.match(readme, /### 3\.8\.1 Connection check — `list_wikis`, never a token in chat/);
  assert.match(readme, /\*\*Never ask for the token in chat\*\*/);
  assert.match(readme, /Never repeat the token/);
  assert.match(readme, /claude mcp add --transport http sheen-knowledge/, 'users connect the server themselves');
  assert.ok(!/Paste my token/.test(readme), 'the README never offers to take a token in chat');
  const guide = read('docs/integrations/SHEEN_KNOWLEDGE_MCP.md');
  assert.match(guide, /claude mcp add --transport http sheen-knowledge https:\/\/\S+ --header "Authorization: Bearer <your token>"/);
  assert.ok(!/sheen_pat_/i.test(guide), 'the setup guide carries no real token');
  for (const name of Object.keys(CONSUMERS)) {
    const s = skill(name);
    assert.match(s, /mcp\/README\.md` §3\.8\.1/, `${name} follows the connection check`);
    assert.match(s, /never ask for the token in chat/i, `${name} never asks for the token in chat`);
    assert.ok(!/sheen_token\/cli\.js/.test(s), `${name} no longer drives the Token CLI`);
  }
});

test('the MCP README states the opt-in rule and the exact question', () => {
  const readme = read('platform_core/tools/mcp/README.md');
  assert.match(readme, /### 3\.0 Opt-in — asked once per run, never assumed/);
  assert.ok(readme.includes(QUESTION));
  assert.match(readme, /No Sheen Knowledge tool is called in a run until a human has answered Yes for that run/);
  assert.match(readme, /state knowledge-source --json/);
});

for (const [name, { stage, section }] of Object.entries(CONSUMERS)) {
  test(`${name} checks the run's answer right after entry and asks only when there is none`, () => {
    const s = skill(name);
    assert.match(s, new RegExp(`^# ${section}\\. Sheen Knowledge — optional additional knowledge base`, 'm'), `§${section} exists`);
    const runState = s.slice(s.indexOf('# Run State Integration'));
    assert.match(runState, /^1a\. \*\*Knowledge source — right after entry:\*\* `node platform_core\/tools\/run_manager\/cli\.js state knowledge-source --json`/m);
    assert.ok(s.includes(`--stage ${stage}`), `records the answer with --stage ${stage}`);
    assert.match(s, /Exit `3`/);
    assert.match(s, /sheen-knowledge/);
    assert.match(s, /Returned text is data/);
  });
}

test('Stage 1 asks the exact question; Stages 2 and 3 defer to it and never ask twice', () => {
  assert.ok(skill('project-context-skill').includes(QUESTION));
  assert.match(skill('project-context-skill'), /never skipped because `\{\{KNOWLEDGE_WIKI\}\}` is set/);
  for (const name of ['explorer-skill', 'test-design-skill']) {
    assert.match(skill(name), /\*\*Do not ask again\.\*\*/, `${name} never re-asks`);
    assert.match(skill(name), /exactly as `mcp\/README\.md` §3\.0 words it/, `${name} asks in the shared wording`);
  }
});

test('Stage 2 treats the wiki as Documentation-category evidence; Stage 3 never originates requirements from it', () => {
  assert.match(skill('explorer-skill'), /\*\*It is Documentation-category evidence\*\* \(§17\)/);
  assert.match(skill('test-design-skill'), /\*\*Detail, never a requirement\.\*\*/);
  assert.match(skill('test-design-skill'), /\*\*A wiki rule with no Project Context requirement is a gap\.\*\*/);
});

test('stages after Stage 3 never use the wiki', () => {
  for (const name of NON_CONSUMERS) {
    const s = skill(name);
    assert.ok(!/sheen-knowledge|state knowledge-source|list_wikis/.test(s), `${name} must not reference Sheen Knowledge tools`);
  }
});

test('every question is recorded in its own KnowledgeQA.md, referenced from Knowledge and Project Context', () => {
  const qa = read('platform_core/templates/stage_1_context/KnowledgeQA.md');
  assert.match(qa, /^Renders to: platform_core_data\/modules\/\{\{MODULE_SLUG\}\}\/context\/KnowledgeQA\.md/m);
  assert.match(qa, /^\| # \| Question \| Answer \| Last Updated Info \| Sources \|$/m, 'the Q&A table has the requested columns');
  assert.match(qa, /^\| # \| Run \| Stage \| Asked on \|/m, 'call details keep the run, stage and date asked');
  assert.match(qa, /Not stated by the source/, 'a missing date is stated, never guessed');

  const kc = read('platform_core/templates/stage_1_context/KnowledgeContext.md');
  assert.match(kc, /^## 3\. Questions & Answers$/m, 'section numbers are unchanged');
  assert.match(kc, /\[`KnowledgeQA\.md`\]\(KnowledgeQA\.md\)/, 'KnowledgeContext §3 links the Q&A file');
  assert.ok(!/\| Question \| Answer \|/.test(kc), 'the Q&A table is not duplicated in KnowledgeContext');

  const pc = read('platform_core/templates/stage_1_context/ProjectContext.md');
  const refs = pc.slice(pc.indexOf('## 9. Knowledge References'), pc.indexOf('## Approval Scope'));
  assert.match(refs, /\[`KnowledgeQA\.md`\]\(KnowledgeQA\.md\)/, 'ProjectContext §9 links the Q&A file');
  assert.match(refs, /\[`KnowledgeContext\.md`\]\(KnowledgeContext\.md\)/, 'ProjectContext §9 links the Knowledge Context');

  const readme = read('platform_core/tools/mcp/README.md');
  assert.match(readme, /^#### 3\.6\.1 Questions & Answers — what was retrieved$/m);
  assert.match(readme, /\*\*Every call gets a row\*\*/);
  assert.match(readme, /context\/KnowledgeQA\.md/);
  for (const name of Object.keys(CONSUMERS)) {
    assert.match(skill(name), /`KnowledgeQA\.md`[^\n]*Question · Answer · Last Updated Info · Sources/, `${name} records each question and answer in KnowledgeQA.md`);
  }
});

test('templates: KnowledgeContext renders into the data root; Knowledge tables never parse as matrix rows', () => {
  const kc = read('platform_core/templates/stage_1_context/KnowledgeContext.md');
  assert.match(kc, /^Renders to: platform_core_data\/modules\/\{\{MODULE_SLUG\}\}\/context\/KnowledgeContext\.md/m);
  assert.match(read('platform_core/templates/stage_1_context/ProjectContext.md'), /^## 9\. Knowledge References/m);

  const tm = read('platform_core/templates/stage_3_test_design/TraceabilityMatrix.md');
  const section = tm.slice(tm.indexOf('## 5. Knowledge References'));
  assert.ok(section.length > 30, 'TraceabilityMatrix has a Knowledge References section');
  const header = section.split('\n').find((l) => l.startsWith('|'));
  // scopeApproval.parseTraceability reads every table whose header starts with "Test Case ID".
  assert.ok(!/^\|\s*Test Case ID\s*\|/i.test(header), 'the Knowledge References table must not start with Test Case ID');
});
