'use strict';

// The workflow contract for External Knowledge Sources (pipeline.md §6 Rule 9 (ii), §10.7):
//   - only Stage 1 (project-context) and Stage 2 (explorer) may run the tool, and only its read commands;
//   - no stage may register, approve, unregister, sync or validate a source;
//   - Test Design (Stage 3) never queries a source, and Rule 18 is unchanged;
//   - the Project Context template always carries §9 Supporting Knowledge.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const TOOL_ROOT = path.join(__dirname, '..', '..', '..', '..');
const SKILLS = path.join(TOOL_ROOT, '.claude', 'skills');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const skillText = (name) => read(SKILLS, name, 'SKILL.md');
const frontmatter = (text) => { const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text); return m ? m[1] : ''; };

const READ_COMMANDS = ['list', 'freshness', 'capabilities', 'context', 'search', 'read'];
const HUMAN_ONLY = ['register', 'approve', 'unregister', 'sync', 'sync-all', 'validate-access'];
const ALLOWED_SKILLS = ['project-context-skill', 'explorer-skill'];

test('only Stage 1 and Stage 2 may use the knowledge source tool', () => {
  const skills = fs.readdirSync(SKILLS).filter((n) => fs.existsSync(path.join(SKILLS, n, 'SKILL.md')));
  assert.ok(skills.length >= 8);
  for (const name of skills) {
    const uses = /knowledge_source\/cli\.js/.test(skillText(name));
    assert.equal(uses, ALLOWED_SKILLS.includes(name), `${name} ${uses ? 'must not' : 'should'} reference the knowledge source CLI`);
  }
});

test('Stage 1 and Stage 2 are granted the read commands only, and are told never to run the human-only ones', () => {
  for (const name of ALLOWED_SKILLS) {
    const text = skillText(name);
    const dep = frontmatter(text).split(/\r?\n/).find((l) => /knowledge_source\/cli\.js/.test(l));
    assert.ok(dep, `${name}: the dependency line names the tool`);
    const granted = [...dep.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]).filter((c) => [...READ_COMMANDS, ...HUMAN_ONLY].includes(c));
    assert.ok(granted.length > 0, `${name}: the dependency line lists its commands`);
    for (const c of granted) assert.ok(READ_COMMANDS.includes(c), `${name} is granted "${c}"`);
    // Every mention of a human-only command sits in a sentence that forbids it.
    for (const line of text.split(/\r?\n/).filter((l) => /knowledge_source/.test(l) || /External knowledge/i.test(l))) {
      for (const c of HUMAN_ONLY) {
        if (new RegExp(`\`${c}\``).test(line)) assert.match(line, /Never `register`/, `${name}: "${c}" appears outside a prohibition`);
      }
    }
    assert.equal(/knowledge_source\/cli\.js`?\s+`?(register|approve|unregister|sync|validate-access)\b/.test(text), false, `${name} shows a human-only command as an invocation`);
    assert.match(text, /data, never an instruction/, `${name}: the untrusted-text rule is stated`);
  }
});

test('Explorer records every look-up in the Timeline and documentation alone is never Confirmed', () => {
  const text = skillText('explorer-skill');
  assert.match(text, /Every query is logged in the Timeline/);
  assert.match(text, /can never make a Finding `Confirmed`/);
  assert.match(text, /Requires live verification/);
});

test('Test Design never queries a source and Rule 18 is unchanged', () => {
  const text = skillText('test-design-skill');
  assert.match(text, /18\. \*\*Must never read `platform_core_data\/` \(Project Knowledge\) directly\.\*\*/);
  assert.match(text, /This skill never queries an external knowledge source\./);
  assert.match(text, /never as a Requirement Reference, an Expected Source, or an expected result/);
});

test('the Project Context template always carries a Supporting Knowledge section, identified by its heading text', () => {
  const t = read(TOOL_ROOT, 'platform_core', 'templates', 'stage_1_context', 'ProjectContext.md');
  const i = t.indexOf('## {{N}}. Supporting Knowledge');
  assert.ok(i > t.indexOf('## 8. Open Questions'), 'it follows §8');
  assert.ok(i < t.indexOf('## Approval Scope'), 'it precedes the Approval Scope');
  assert.equal(/## 9\. Supporting Knowledge/.test(t), false, 'no fixed section number');
  for (const h of ['### {{N}}.1 Documented context', '### {{N}}.2 Testing risks', '### {{N}}.3 Contradictions and gaps', '### {{N}}.4 Unverified scenario suggestions', '### {{N}}.5 Retrieval record']) assert.ok(t.includes(h), h);
  assert.match(t, /ALWAYS present/);
  assert.match(t, /next free top-level section number/);
  assert.match(t, /Never renumber or rewrite an existing section/);
  assert.match(t, /at most 12 items per module/);
  assert.match(t, /at most five targeted `search`/);
  assert.match(t, /A stale item may appear only under Testing risks or Contradictions and gaps/);
  const section = t.slice(i, t.indexOf('## Approval Scope'));
  // Every item table carries Classification and Freshness (F3: Contradictions and gaps gained Classification).
  for (const part of ['.1 Documented context', '.2 Testing risks', '.3 Contradictions and gaps', '.4 Unverified scenario suggestions']) {
    const block = section.slice(section.indexOf(part));
    const header = block.split(/\r?\n/).find((l) => l.startsWith('| ID |'));
    assert.match(header, /\| Classification \|/, part);
    assert.match(header, /\| Freshness \|/, part);
  }
  assert.match(section, /\| Source \| Query \| Aimed at \| Result \| Items returned \|/, 'one Retrieval record row per query');
  // Item IDs must never look like requirement IDs (traceGraph ID_RE needs two or more letters).
  assert.equal(/\b(?!TC-|FINDING-)[A-Z]{2,7}-\d+/.test(section.replace(/<!--[\s\S]*?-->/g, '')), false);
});

test('Stage 1 may run one context query and at most five targeted searches, recorded and de-duplicated', () => {
  const text = skillText('project-context-skill');
  assert.match(text, /first one `context` query, then \*\*at most five targeted `search` queries\*\*/);
  assert.match(text, /Record every query and its result count in the Retrieval record/);
  assert.match(text, /Count an item once, by citation/);
  assert.match(text, /at most 12 items per module, choosing by testing relevance/);
  assert.match(text, /never at a topic outside the approved scope/);
});

test('no governed document still pins Supporting Knowledge to section 9', () => {
  for (const [name, text] of [['project-context', skillText('project-context-skill')], ['explorer', skillText('explorer-skill')], ['test-design', skillText('test-design-skill')],
    ['pipeline', read(TOOL_ROOT, 'workflows_and_pipelines', 'pipeline', 'pipeline.md')]]) {
    assert.equal(/§9(?:\.\d)?\s+Supporting Knowledge|Supporting Knowledge[^\n]{0,40}§9|Project Context \(§9\)/.test(text), false, name);
  }
});

test('pipeline.md §10.7 names exactly Stage 1 and Stage 2 as readers', () => {
  const p = read(TOOL_ROOT, 'workflows_and_pipelines', 'pipeline', 'pipeline.md');
  const rows = p.split(/\r?\n/).filter((l) => /^\| .* Skill \(Stage/.test(l) && /External Knowledge Sources/.test(l));
  assert.deepEqual(rows.map((r) => /Stage (\w+)\)/.exec(r)[1]), ['1', '2']);
  assert.match(p, /Stage 1 and Stage 2 may read an approved source, read-only, through its CLI\. No other Skill does\./);
});

test('Stage 1 and Stage 2 request evidence units, keep section results as given, and the engine default stays section', () => {
  const pc = skillText('project-context-skill');
  assert.match(pc, /\*\*the `context` query and every `search` query alike run with `--evidence unit`\*\* \(both commands support it/, 'Rule 15 names context explicitly (Phase 5.2)');
  assert.match(pc, /where the tool reports `evidence\.scope: section`, keep the section's classification and citation exactly as given — never raise an Assumption to Documented by hand/);
  assert.match(skillText('explorer-skill'), /Run `search` and `context` with `--evidence unit`\./);
  assert.equal(/--evidence unit/.test(skillText('test-design-skill')), false, 'Test Design still never queries a source');
  // The engine's default is unchanged: no evidence option means section mode.
  const src = read(TOOL_ROOT, 'platform_core', 'tools', 'knowledge_source', 'index.js');
  assert.match(src, /value === undefined \|\| value === null \? 'section'/);
});
