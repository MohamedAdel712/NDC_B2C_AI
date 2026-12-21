#!/usr/bin/env node
// Automation Root CLI. See workflows_and_pipelines/pipeline/pipeline.md (Clean Start — Automation Root).
//
// All executable automation code lives in ONE place: the configured Automation Root
// (platform.config.json `automation.projectRoot` — there is no default). When none is configured, or its location
// changed and was not confirmed, these commands refuse with AUTOMATION_ROOT_NOT_CONFIGURED /
// AUTOMATION_ROOT_RELOCATION_UNCONFIRMED; see `agentic-testing automation-root status`.
//
//   node platform_core/tools/automation_lifecycle/cli.js resolve-root --module <slug> [--json] [--root <dir>]
//                                              # WHERE automation code lives. Every stage asks this
//                                              # instead of building a path.
//   node platform_core/tools/automation_lifecycle/cli.js check-write --plan <plan> --paths a,b,c [--root <dir>]
//                                              # add-only gate for Stage 4A: refuses a path outside the
//                                              # Automation Root, an existing file, `..`, an absolute path
//                                              # or a symlink escape. Non-zero exit when anything is refused.
//   node platform_core/tools/automation_lifecycle/cli.js check-retired --module <slug>
//                                              # asserts no tests_* project sits in the module's data folder
//
// Placement (placement.js — one mechanism for 4A, 5A and 5H; project-agnostic, no framework default):
//   ... discover [--json]                        what the Automation Root IS: language, framework (from build
//                                              # evidence), build system, page/locator/test/test-data layout,
//                                              # shared utilities. Read intent.
//   ... placement-plan --module <slug> [--app <application>] [--module-path <p>] [--name <Base>]
//                      [--assets kind:Name,...] [--out <dataRoot>/.../AutomationPlacementPlan.json] [--json]
//                                              # the Automation Placement Plan (write intent). Exit 2 = not ready:
//                                              # missing information or conflicts the user must answer.
//   ... placement-approve --plan <file> --approved-by <name>
//                                              # named approval bound to the plan's fingerprint, root and identity
//   ... check-write --plan <file> --paths a,b,c  # add-only gate, restricted to the approved plan's new files
//   ... locate --module <slug> [--app <a>] [--module-path <p>]
//                                              # read-only: the module's existing files, for 5A/5H file discovery
//
// Changing an EXISTING automation file is not done here: it is a Stage 5H repair under an approved patch
// (run_manager/repairGovernance.js).
//
// `--modules-dir` overrides where modules/ is looked for (defaults to platform_core_data/modules).

const { resolveAutomationRoot, assertModuleDirRetired } = require('./automationRoot');
const fs = require('fs');
const path = require('path');
const { planAddOnlyWrites } = require('./automationWrite');
const {
  placementRoot, discoverStructure, publicDiscovery, buildPlacementPlan, approvePlacementPlan, verifyApprovedPlan, locateModuleFiles, renderPlacementPlan,
  currentBinding, planLocationProblem,
} = require('./placement');

const DEFAULT_MODULES_DIR = 'platform_core_data/modules';

function modulesDir(args) {
  return typeof args['modules-dir'] === 'string' ? args['modules-dir'] : DEFAULT_MODULES_DIR;
}

/** Splits a comma-separated CLI list, tolerating spaces and a trailing comma. */
function listArg(value) {
  if (typeof value !== 'string') return [];
  return value.split(',').map((s) => s.trim()).filter(Boolean);
}

function requiredArg(args, name, why) {
  const value = args[name];
  if (typeof value !== 'string' || !value) {
    throw new Error(`Missing --${name} — ${why}`);
  }
  return value;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        out[key] = true;
      } else {
        out[key] = next;
        i += 1;
      }
    }
  }
  return out;
}

/**
 * The Automation Root, through the central gate. `--root` is an override for this process only: it goes through
 * the same validation and identity check as the configured value (a different location than the recorded one is
 * refused until confirmed), so it cannot be used to point an operation at another project unnoticed.
 */
function automationRootOf(args, intent) {
  // eslint-disable-next-line global-require
  const { requireAutomationRoot } = require('../platform_paths/paths');
  const override = typeof args.root === 'string' && args.root ? { automationProjectRoot: path.resolve(args.root) } : {};
  // intent: 'read' (where is the suite) or 'write' (add-only generation) — an unrecorded root can be read, not written.
  return requireAutomationRoot({ ...override, intent }).root;
}

function cmdResolveRoot(args) {
  const slug = requiredArg(args, 'module', 'resolution is per module.');
  const resolved = resolveAutomationRoot(slug, {
    modulesDir: modulesDir(args),
    automationRoot: automationRootOf(args, 'read'),
  });
  if (args.json) {
    console.log(JSON.stringify(resolved, null, 2));
    return resolved;
  }
  console.log(`Module:        ${resolved.slug}`);
  console.log('Source of truth: Automation Root (platform.config.json automation.projectRoot)');
  console.log(`Root:          ${resolved.root}`);
  console.log(`Exists:        ${resolved.exists}`);
  return resolved;
}

function cmdCheckWrite(args) {
  const paths = listArg(args.paths);
  if (!paths.length) throw Object.assign(new Error('--paths a,b,c is required (paths relative to the Automation Root).'), { code: 'INVALID_ARGUMENT' });
  // An approved Automation Placement Plan is MANDATORY: there is no plan-less mode. Every path must be a new file of
  // that plan for the current root, identity and standards, and still pass the unchanged add-only gate.
  const gate = automationGate(args, 'write'); // root/identity refusals first: they are the more fundamental problem
  if (typeof args.plan !== 'string' || !args.plan) {
    throw Object.assign(new Error('--plan <runs/<run>/metadata/AutomationPlacementPlan.json> is required: new automation files are created only under an approved Automation Placement Plan (placement-plan, then placement-approve).'), { code: 'PLACEMENT_PLAN_REQUIRED' });
  }
  assertPlanLocation(args.plan);
  const added = planAddOnlyWrites(gate.root, paths);
  const bound = verifyApprovedPlan(readPlan(args.plan), currentBinding(gate), paths);
  const refused = [...bound.refused, ...added.refused.filter((r) => !bound.refused.some((b) => b.path === r.path))];
  const verdict = { ok: refused.length === 0, root: added.root, allowed: added.allowed.filter((p) => !refused.some((r) => r.path === p)), refused, plan: args.plan };
  console.log(JSON.stringify(verdict, null, 2));
  if (!verdict.ok) process.exitCode = 1;
  return verdict;
}

// ------------------------------------------------------------------------------------------- placement

function automationGate(args, intent) {
  // --root is validated and identity-checked exactly like the configured value (never a fallback path).
  return placementRoot({ intent, automationProjectRoot: typeof args.root === 'string' && args.root ? path.resolve(args.root) : undefined });
}

function readPlan(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    throw Object.assign(new Error(`Cannot read the Automation Placement Plan ${file}: ${e.message}`), { code: 'PLAN_INVALID' });
  }
}

/** A plan file is a process artifact: it must live under the data root, never in the Automation Root. */
function assertPlanLocation(file) {
  // eslint-disable-next-line global-require
  const { resolveRoots } = require('../platform_paths/paths');
  const problem = planLocationProblem(resolveRoots().dataRoot, file);
  if (problem) throw Object.assign(new Error(`Plan location refused: ${problem}.`), { code: 'PLAN_LOCATION_REFUSED' });
}

function placementArgs(args, gate) {
  return {
    root: gate.root,
    rootId: gate.rootId,
    project: gate.project,
    module: requiredArg(args, 'module', 'placement is per module.'),
    app: typeof args.app === 'string' ? args.app : null,
    modulePath: typeof args['module-path'] === 'string' ? args['module-path'] : null,
    name: typeof args.name === 'string' ? args.name : null,
    assets: listArg(args.assets),
  };
}

function cmdDiscover(args) {
  const gate = automationGate(args, 'read');
  const d = publicDiscovery(discoverStructure(gate.root));
  console.log(JSON.stringify({ rootStatus: gate.status, rootId: gate.rootId, ...d }, null, 2));
  return d;
}

function cmdPlacementPlan(args) {
  const gate = automationGate(args, 'write');
  const plan = buildPlacementPlan(placementArgs(args, gate));
  if (typeof args.out === 'string') {
    assertPlanLocation(args.out);
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(args.out, `${JSON.stringify(plan, null, 2)}\n`);
    fs.writeFileSync(args.out.replace(/\.json$/i, '') + '.md', renderPlacementPlan(plan));
  }
  console.log(args.json ? JSON.stringify(plan, null, 2) : renderPlacementPlan(plan));
  if (!plan.ready) process.exitCode = 2; // not an error: the plan needs the user's answers before approval
  return plan;
}

function cmdPlacementApprove(args) {
  const file = requiredArg(args, 'plan', 'the plan file written by placement-plan --out.');
  assertPlanLocation(file);
  const gate = automationGate(args, 'write');
  const plan = readPlan(file);
  // The plan must still hold for the CURRENT root and identity, and every proposed file must still be new.
  const sameRoot = String(gate.root).toLowerCase() === String(plan.automationRoot).toLowerCase() && (gate.rootId || null) === (plan.automationRootId || null);
  const std = plan.standards && plan.standards.standardsFile ? plan.standards.standardsFile.sha256 : null;
  if (std !== currentBinding(gate).standardsSha256) throw Object.assign(new Error('The project standards file changed since the plan was generated. Regenerate the plan.'), { code: 'PLAN_STALE' });
  if (!sameRoot) throw Object.assign(new Error('The Automation Root or its identity changed since the plan was generated. Regenerate the plan.'), { code: 'PLAN_STALE' });
  const now = planAddOnlyWrites(gate.root, (plan.files || []).map((f) => f.path));
  if (!now.ok) throw Object.assign(new Error(`The plan is stale: ${now.refused.map((r) => `${r.path} (${r.reason})`).join('; ')}. Regenerate it.`), { code: 'PLAN_STALE' });
  const approved = approvePlacementPlan(plan, args['approved-by']);
  fs.writeFileSync(file, `${JSON.stringify(approved, null, 2)}\n`);
  fs.writeFileSync(file.replace(/\.json$/i, '') + '.md', renderPlacementPlan(approved));
  console.log(`Approved by ${approved.approval.approvedBy}: ${approved.files.length} new file(s), fingerprint ${approved.fingerprint}.`);
  return approved;
}

function cmdLocate(args) {
  const gate = automationGate(args, 'read');
  const found = locateModuleFiles({ ...placementArgs(args, gate), assets: null });
  console.log(JSON.stringify(found, null, 2));
  if (found.missing.length || found.conflicts.length) process.exitCode = 2;
  return found;
}

function cmdCheckRetired(args) {
  const slug = requiredArg(args, 'module', 'the check is per module.');
  const result = assertModuleDirRetired(slug, { modulesDir: modulesDir(args) });
  console.log(result.message);
  if (!result.ok) process.exitCode = 1;
  return result;
}

function main() {
  const [sub, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  switch (sub) {
    case 'resolve-root': cmdResolveRoot(args); break;
    case 'check-write': cmdCheckWrite(args); break;
    case 'check-retired': cmdCheckRetired(args); break;
    case 'discover': cmdDiscover(args); break;
    case 'placement-plan': cmdPlacementPlan(args); break;
    case 'placement-approve': cmdPlacementApprove(args); break;
    case 'locate': cmdLocate(args); break;
    default:
      console.error('Usage: cli.js <resolve-root|check-write|check-retired|discover|placement-plan|placement-approve|locate> [options]');
      process.exitCode = 1;
  }
}

if (require.main === module) {
  // No command ends in a raw stack trace: a refusal or an unexpected error is reported as one line with
  // its code, and the exit code says it failed. Nothing is retried or swallowed.
  try {
    main();
  } catch (err) {
    const first = String(err && err.message ? err.message : err).split('\n').filter((l) => l.trim()).slice(0, 3).join(' — ');
    console.error(`${err && err.code && typeof err.code === 'string' ? err.code : 'ERROR'}: ${first}`);
    if (process.env.AGENTIC_DEBUG) console.error(err && err.stack);
    process.exitCode = 1;
  }
}

module.exports = { parseArgs };
