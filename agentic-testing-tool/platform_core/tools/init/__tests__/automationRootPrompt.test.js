// Phase 1 — interactive and non-interactive onboarding of the Automation Root.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { promptAutomationProject } = require('../prompt');
const { resolveRoots } = require('../../platform_paths/paths');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BIN = path.join(REPO, 'bin', 'agentic-testing.js');

function ws() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-ar-'));
  const target = path.join(root, 'app');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'package.json'), '{"name":"app"}');
  const project = path.join(root, 'proj');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'pom.xml'), '<project/>');
  return { root, target, project, tool: path.join(target, 'agentic-testing-tool'), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** A scripted terminal: answers in order, records the prompts and the output. */
function script(answers) {
  const asked = []; const out = [];
  const queue = answers.slice();
  return { asked, out, ask: async (q) => { asked.push(q); if (!queue.length) throw new Error(`unexpected prompt: ${q}`); return queue.shift(); }, log: (l) => out.push(l) };
}

test('interactive: select an existing project — shows the resolved path and asks for confirmation', async () => {
  const w = ws();
  try {
    const t = script(['1', w.project, 'y']);
    const r = await promptAutomationProject({ toolRoot: w.tool, ask: t.ask, log: t.log, cwd: w.root });
    assert.deepEqual(r, { mode: 'existing', path: w.project });
    assert.ok(t.out.some((l) => l.includes(`Resolved path: ${w.project.split(path.sep).join('/')}`)));
    assert.ok(t.asked.some((q) => /Use this path\?/.test(q)), 'explicit confirmation before it is accepted');
    assert.equal(fs.existsSync(w.tool), false, 'the prompt creates and saves nothing');
  } finally { w.cleanup(); }
});

test('interactive: configure a new folder — displayed as "will be created", not created by the prompt', async () => {
  const w = ws();
  try {
    const fresh = path.join(w.root, 'brand-new');
    const t = script(['2', 'brand-new', 'y']);
    const r = await promptAutomationProject({ toolRoot: w.tool, ask: t.ask, log: t.log, cwd: w.root });
    assert.deepEqual(r, { mode: 'new', path: fresh });
    assert.ok(t.out.some((l) => /Will be created when you apply the install plan/.test(l)));
    assert.equal(fs.existsSync(fresh), false);
  } finally { w.cleanup(); }
});

test('interactive: unusable paths are explained and re-asked; declining or skipping selects nothing', async () => {
  const w = ws();
  try {
    const t = script(['1', path.join(w.root, 'ghost'), w.target, w.project, 'n', '', '3']);
    const r = await promptAutomationProject({ toolRoot: w.tool, ask: t.ask, log: t.log, cwd: w.root });
    assert.equal(r, null, 'declined, backed out, then skipped');
    const text = t.out.join('\n');
    assert.match(text, /Not usable: does not exist/);
    assert.match(text, /overlaps the Tool Root/);
    const s2 = script(['3']);
    assert.equal(await promptAutomationProject({ toolRoot: w.tool, ask: s2.ask, log: s2.log }), null);
    const s3 = script(['']);
    assert.equal(await promptAutomationProject({ toolRoot: w.tool, ask: s3.ask, log: s3.log }), null, 'blank = skip, never a default');
  } finally { w.cleanup(); }
});

test('interactive: choosing "new" for a non-empty folder is refused with a pointer to option 1', async () => {
  const w = ws();
  try {
    const t = script(['2', w.project, '', '3']);
    assert.equal(await promptAutomationProject({ toolRoot: w.tool, ask: t.ask, log: t.log, cwd: w.root }), null);
    assert.match(t.out.join('\n'), /not empty \(choose option 1/);
  } finally { w.cleanup(); }
});

// ---- the real CLI, non-interactively (stdin is not a TTY under test) -------------------------------

const cli = (args, cwd) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd, env: { ...process.env, AGENTIC_TESTING_AUTOMATION_ROOT: '' } });

test('CLI non-interactive: init --yes without a flag leaves the root unconfigured and does not prompt', () => {
  const w = ws();
  try {
    const r = cli(['init', '--target', w.target, '--yes', '--no-mcp'], w.target);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Automation root: \(not configured/);
    const roots = resolveRoots({ startDir: w.tool, env: {}, fresh: true, manager: { protocol: 2 } });
    assert.equal(roots.automation.status, 'unconfigured');
    const st = cli(['automation-root', 'status', '--target', w.tool, '--json'], w.target);
    assert.equal(st.status, 0, st.stderr);
    assert.equal(JSON.parse(st.stdout).status, 'unconfigured');
  } finally { w.cleanup(); }
});

test('CLI: init --automation-root establishes the shared identity; another location needs --relocation, a different project needs switch', () => {
  const w = ws();
  try {
    const r = cli(['init', '--target', w.target, '--yes', '--no-mcp', '--automation-root', w.project], w.target);
    assert.equal(r.status, 0, r.stderr);
    const st = JSON.parse(cli(['automation-root', 'status', '--target', w.tool, '--json'], w.target).stdout);
    assert.equal(st.status, 'verified');
    assert.equal(st.model, 'shared');

    const other = path.join(w.root, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'a.txt'), 'a');
    const bare = cli(['automation-root', 'set', '--target', w.tool, '--path', other, '--yes'], w.target);
    assert.equal(bare.status, 1);
    assert.match(bare.stderr, /--relocation .*switch/s);
    const replace = cli(['automation-root', 'set', '--target', w.tool, '--path', other, '--replace', '--yes'], w.target);
    assert.equal(replace.status, 1, '--replace never mints a new shared identity through set');
    assert.match(replace.stderr, /switch/);

    const dry = cli(['automation-root', 'switch', '--target', w.tool, '--path', other, '--reason', 'new suite', '--approved-by', 'QA Lead', '--dry-run'], w.target);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /Dry run - nothing was written/);
    assert.equal(JSON.parse(cli(['automation-root', 'status', '--target', w.tool, '--json'], w.target).stdout).rootId, st.rootId);

    const noApproval = cli(['automation-root', 'switch', '--target', w.tool, '--path', other, '--reason', 'x', '--yes'], w.target);
    assert.equal(noApproval.status, 1);
    assert.match(noApproval.stderr, /named approval/);
    const noConfirm = cli(['automation-root', 'switch', '--target', w.tool, '--path', other, '--reason', 'new suite', '--approved-by', 'QA Lead'], w.target);
    assert.equal(noConfirm.status, 1, 'a non-interactive shell never confirms for you');
    assert.match(noConfirm.stdout, /Refusing without confirmation/);

    const applied = cli(['automation-root', 'switch', '--target', w.tool, '--path', other, '--reason', 'new suite', '--approved-by', 'QA Lead', '--yes'], w.target);
    assert.equal(applied.status, 0, applied.stderr);
    const after = JSON.parse(cli(['automation-root', 'status', '--target', w.tool, '--json'], w.target).stdout);
    assert.equal(after.status, 'verified');
    assert.notEqual(after.rootId, st.rootId, 'a different project gets a new identity');
    const sharedRec = JSON.parse(fs.readFileSync(path.join(w.tool, 'platform_core_data', 'automation_identity.json'), 'utf8'));
    assert.equal(sharedRec.previousIdentities.at(-1).automationRootId, st.rootId, 'the old identity is retired, not lost');
    assert.equal(sharedRec.previousIdentities.at(-1).retiredBy, 'QA Lead');
  } finally { w.cleanup(); }
});

test('CLI: a hand-edited config path is relocation-pending and confirm needs an explicit statement', () => {
  const w = ws();
  try {
    cli(['init', '--target', w.target, '--yes', '--no-mcp', '--automation-root', w.project], w.target);
    const moved = path.join(w.root, 'proj-moved');
    fs.renameSync(w.project, moved);
    const cfgPath = path.join(w.tool, 'platform.config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.automation.projectRoot = '../../proj-moved';
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

    const st = JSON.parse(cli(['automation-root', 'status', '--target', w.tool, '--json'], w.target).stdout);
    assert.equal(st.status, 'relocation-pending');
    assert.equal(st.assessment.content.contentDigest, 'equal', 'the evidence is shown to the person confirming');
    assert.deepEqual(st.assessment.contradictions, []);

    const noStatement = cli(['automation-root', 'confirm', '--target', w.tool, '--yes'], w.target);
    assert.equal(noStatement.status, 1);
    assert.match(noStatement.stderr, /--relocation .* --replace/s);

    const yesIsNotEnough = cli(['automation-root', 'confirm', '--target', w.tool, '--relocation', '--yes'], w.target);
    assert.equal(yesIsNotEnough.status, 1, 'a generic yes never confirms an identity');
    // This project has no build-manifest identity, so the evidence is only weak and must be accepted explicitly.
    const weak = cli(['automation-root', 'confirm', '--target', w.tool, '--relocation', '--confirm-root-id', st.rootId], w.target);
    assert.equal(weak.status, 1);
    assert.match(weak.stderr, /WEAK/);
    const ok = cli(['automation-root', 'confirm', '--target', w.tool, '--relocation', '--accept-weak-evidence', '--confirm-root-id', st.rootId], w.target);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(cli(['automation-root', 'status', '--target', w.tool, '--json'], w.target).stdout).status, 'verified');

    const doctor = cli(['doctor', '--target', w.tool], w.target);
    assert.match(doctor.stdout, /Automation Root: .*proj-moved/);
  } finally { w.cleanup(); }
});
