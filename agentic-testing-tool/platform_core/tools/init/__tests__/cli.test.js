// CLI output contracts (IMPLEMENTATION-PLAN.md §4.5, ARCHITECTURE.md §9.5): V1–V5, J1–J5. Each test
// spawns the real CLI with an argument array (no shell) from an unrelated temporary directory.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BIN = path.join(REPO, 'bin', 'agentic-testing.js');
const VERSION = require(path.join(REPO, 'package.json')).version;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-cli-'));
test.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const cli = (args, cwd = work) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });

// A dry run reports the refusal the real run would give (QA F-09): off Windows replacing an installation is
// refused, so a dry upgrade there exits 1 with the plan and `refusedWhenApplied`.
function dryPlan(r) {
  const plan = JSON.parse(r.stdout);
  if (process.platform === 'win32') assert.strictEqual(r.status, 0, r.stderr);
  else assert.ok(r.status === 0 || /refused here/.test(plan.refusedWhenApplied), r.stderr);
  return plan;
}

function tree(dir) {
  const out = [];
  const walk = (a) => { for (const n of fs.readdirSync(a).sort()) { const f = path.join(a, n); const s = fs.lstatSync(f); out.push(`${path.relative(dir, f)}:${s.size}:${s.mtimeMs}`); if (s.isDirectory()) walk(f); } };
  walk(dir);
  return out.join('\n');
}

let fixture = null;
function installed() {
  if (fixture) return fixture;
  fixture = path.join(work, 'host');
  fs.mkdirSync(fixture);
  fs.writeFileSync(path.join(fixture, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  const r = cli(['init', '--target', fixture, '--yes', '--no-mcp', '--git-mode', 'off']);
  assert.strictEqual(r.status, 0, r.stderr);
  return fixture;
}

for (const [id, args] of [['V1', ['--version']], ['V2', ['-v']], ['V3', ['doctor', '--version']], ['V4', ['--help', '--version']]]) {
  test(`${id}: ${args.join(' ')} prints only the version`, () => {
    const r = cli(args);
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.stdout, `${VERSION}\n`);
    assert.strictEqual(r.stderr, '');
    assert.ok(!/Mode:/.test(r.stdout));
  });
}

test('V5: --help and no arguments print the usage', () => {
  for (const args of [['--help'], []]) {
    const r = cli(args);
    assert.strictEqual(r.status, 0);
    assert.ok(r.stdout.startsWith('agentic-testing'));
  }
});

test('J1: upgrade --dry-run --json prints exactly one JSON document and changes nothing', () => {
  const host = installed();
  const tool = path.join(host, 'agentic-testing-tool');
  const before = tree(tool);
  const r = cli(['upgrade', '--target', host, '--dry-run', '--json', '--attest-quiescent']);
  const plan = dryPlan(r);
  assert.ok(Array.isArray(plan.operations));
  assert.strictEqual(path.resolve(plan.targetRoot), path.resolve(host));
  assert.ok(plan.operations.some((o) => o.op === 'swap-dirs'));
  assert.ok(!plan.operations.some((o) => o.op === 'replace-dir' || o.op === 'rewrite-config'));
  assert.strictEqual(tree(tool), before);
});

test('upgrade re-applies the install-time choices (--no-mcp, --skills) instead of defaults', () => {
  const host = fs.mkdtempSync(path.join(work, 'choices-'));
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  const i = cli(['init', '--target', host, '--yes', '--no-mcp', '--skills', 'explorer-skill', '--git-mode', 'off']);
  assert.strictEqual(i.status, 0, i.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(host, 'agentic-testing-tool', '.install_manifest.json'), 'utf8'));
  assert.deepStrictEqual(manifest.installOptions, { mcp: false, context7: true, skills: 'explorer-skill' });

  const targets = (plan) => plan.operations.map((o) => o.path || o.to || '').filter(Boolean);
  const up = cli(['upgrade', '--target', host, '--dry-run', '--json', '--attest-quiescent']);
  const plan = dryPlan(up);
  assert.deepStrictEqual(plan.installOptions, manifest.installOptions);
  assert.ok(!targets(plan).some((p) => p.endsWith('/.mcp.json')), 'upgrade must not add .mcp.json');
  assert.ok(!targets(plan).some((p) => /\/\.claude\/skills\/(?!explorer-skill\/)/.test(p)), 'upgrade must not add other Skills');
  assert.match(up.stderr, /Keeping the install-time choices: --no-mcp --skills explorer-skill/);

  // A flag given at upgrade time still wins.
  const all = dryPlan(cli(['upgrade', '--target', host, '--dry-run', '--json', '--attest-quiescent', '--skills', 'all']));
  assert.strictEqual(all.installOptions.skills, 'all');
});

/** Installs with `flags`, then removes `installOptions` from the manifest, as an older installation has. */
function legacyInstall(name, flags, before = () => {}) {
  const host = fs.mkdtempSync(path.join(work, `${name}-`));
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  before(host);
  const r = cli(['init', '--target', host, '--yes', '--git-mode', 'off', ...flags]);
  assert.strictEqual(r.status, 0, r.stderr);
  const mf = path.join(host, 'agentic-testing-tool', '.install_manifest.json');
  const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
  const recorded = manifest.installOptions;
  delete manifest.installOptions;
  fs.writeFileSync(mf, `${JSON.stringify(manifest, null, 2)}\n`);
  const up = cli(['upgrade', '--target', host, '--dry-run', '--json', '--attest-quiescent']);
  return { recorded, plan: dryPlan(up) };
}

test('older installation: a missing .mcp.json stays missing', () => {
  const { plan } = legacyInstall('legacy-nomcp', ['--no-mcp']);
  assert.strictEqual(plan.installOptions.mcp, false);
});

test('older installation: --no-mcp with the team\'s own .mcp.json is not merged into', () => {
  const { plan } = legacyInstall('legacy-team-mcp', ['--no-mcp'], (host) => {
    fs.writeFileSync(path.join(host, '.mcp.json'), '{"mcpServers":{"team-server":{"command":"x"}}}\n');
  });
  assert.strictEqual(plan.installOptions.mcp, false);
  assert.ok(!plan.operations.some((o) => (o.to || o.path || '').endsWith('/.mcp.json')));
});

test('older installation: --no-context7 and a Skill subset are inferred from .mcp.json and the manifest', () => {
  const { recorded, plan } = legacyInstall('legacy-c7', ['--no-context7', '--skills', 'explorer-skill,reporting-skill']);
  assert.deepStrictEqual(recorded, { mcp: true, context7: false, skills: 'explorer-skill,reporting-skill' }, '--no-context7 is recorded');
  assert.deepStrictEqual(plan.installOptions, recorded);
});

test('an unknown Skill name is refused before anything is written', () => {
  const host = fs.mkdtempSync(path.join(work, 'bad-skill-'));
  const r = cli(['init', '--target', host, '--yes', '--skills', 'explorer-skill,../../evil']);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /Unknown Skill name\(s\): \.\.\/\.\.\/evil/);
  assert.deepStrictEqual(fs.readdirSync(host), []);
});

test('J2: init --dry-run --json without --target keeps stdout pure JSON', () => {
  const dir = fs.mkdtempSync(path.join(work, 'j2-'));
  const r = cli(['init', '--dry-run', '--json'], dir);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(Array.isArray(JSON.parse(r.stdout).operations));
});

test('J3: init --target --dry-run --json', () => {
  const dir = fs.mkdtempSync(path.join(work, 'j3-'));
  const r = cli(['init', '--target', dir, '--dry-run', '--json']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(Array.isArray(JSON.parse(r.stdout).operations));
});

test('J4: --json without --dry-run is refused and changes nothing', () => {
  const host = installed();
  const tool = path.join(host, 'agentic-testing-tool');
  const before = tree(tool);
  const r = cli(['upgrade', '--target', host, '--json']);
  assert.strictEqual(r.status, 1);
  assert.ok(/--json requires --dry-run/.test(r.stderr));
  assert.strictEqual(tree(tool), before);
});

test('doctor: Execution Safety samples are evaluated on the policy\'s own environment, matching summary', () => {
  const host = path.join(work, 'host-safety');
  fs.mkdirSync(host);
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host-safety","version":"1.0.0"}\n');
  const i = cli(['init', '--target', host, '--yes', '--no-mcp', '--git-mode', 'off']);
  assert.strictEqual(i.status, 0, i.stderr);
  const policy = JSON.parse(fs.readFileSync(path.join(REPO, 'platform_core', 'templates', 'execution_safety', 'execution_safety_policy.json'), 'utf8'));
  policy.environment = 'Staging';
  fs.writeFileSync(path.join(host, 'agentic-testing-tool', 'platform_core_data', 'knowledge_base', 'execution_safety_policy.json'), JSON.stringify(policy, null, 2));

  const r = cli(['doctor', '--target', host]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Sample decisions on Staging \(the policy's own environment\):/);
  // Before the fix every sample resolved as an environment mismatch: "Forbidden (absolute)".
  assert.match(r.stdout, /READ Shared:\s+Allowed\b/);
  assert.match(r.stdout, /UPDATE Shared:\s+Approval Required\b/);
  assert.match(r.stdout, /DELETE Shared:\s+Forbidden \(absolute\)/);
  assert.match(r.stdout, /PAYMENT:\s+Forbidden \(absolute\)/);
});

test('J5: doctor --json prints JSON', () => {
  const host = installed();
  const r = cli(['doctor', '--target', host, '--json']);
  assert.strictEqual(r.status, 0, r.stderr);
  JSON.parse(r.stdout);
});

test('upgrade without the maintenance-window attestation is refused and changes nothing', () => {
  const host = installed();
  const tool = path.join(host, 'agentic-testing-tool');
  const before = tree(tool);
  const r = cli(['upgrade', '--target', host, '--yes']);
  assert.strictEqual(r.status, 1);
  // Windows asks for the attestation; elsewhere replacing an installation is refused before that.
  assert.ok(process.platform === 'win32' ? /attest-quiescent/.test(r.stderr) : /not a supported target \(Windows only\)/.test(r.stderr), r.stderr);
  assert.strictEqual(tree(tool), before);
});

test('real CLI on Windows/NTFS: upgrade an existing installation (real volume classification and process scan), then doctor', { skip: process.platform !== 'win32' && 'Windows-only target' }, () => {
  const host = installed();
  const tool = path.join(host, 'agentic-testing-tool');
  const cfg = path.join(tool, 'platform.config.json');
  fs.appendFileSync(cfg, ' ');
  const cfgBefore = fs.readFileSync(cfg);
  const foreign = path.join(tool, 'platform_core', 'team-notes.txt');
  fs.writeFileSync(foreign, 'ours');
  const r = cli(['upgrade', '--target', host, '--yes', '--attest-quiescent']);
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.ok(fs.readFileSync(cfg).equals(cfgBefore), 'config byte-identical');
  assert.ok(!fs.existsSync(foreign), 'foreign file not carried into the new tree');
  const up = path.join(tool, '.upgrade');
  const txs = fs.readdirSync(up).filter((n) => n.startsWith('tx-'));
  assert.ok(txs.some((tx) => fs.existsSync(path.join(up, tx, 'preserved', 'platform_core', 'team-notes.txt'))), 'foreign file preserved');
  const d = cli(['doctor', '--target', host]);
  assert.strictEqual(d.status, 0, d.stderr);
  const m = JSON.parse(fs.readFileSync(path.join(tool, '.install_manifest.json'), 'utf8'));
  assert.strictEqual(m.manifestVersion, 2);
  assert.strictEqual(m.version, VERSION);
});

test('N-1: an unreadable .install_manifest.json stops upgrade with a clear message and changes nothing', () => {
  const host = fs.mkdtempSync(path.join(work, 'badmanifest-'));
  fs.writeFileSync(path.join(host, 'package.json'), '{"name":"host","version":"1.0.0"}\n');
  assert.strictEqual(cli(['init', '--target', host, '--yes', '--no-mcp', '--git-mode', 'off']).status, 0);
  const tool = path.join(host, 'agentic-testing-tool');
  fs.writeFileSync(path.join(tool, '.install_manifest.json'), '{not json');
  const before = tree(tool);
  const r = cli(['upgrade', '--target', host, '--dry-run', '--attest-quiescent']);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /\.install_manifest\.json cannot be read as JSON .*nothing was changed/);
  assert.doesNotMatch(r.stderr, /^\s+at /m, 'no stack trace');
  assert.strictEqual(tree(tool), before);
});
