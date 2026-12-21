// Install/upgrade/uninstall for the Agentic AI Testing Platform.
//
// Two install routes share this code exactly: `node bin/agentic-testing.js init` and
// scripts/init.sh / scripts/init.ps1 both call installPlatform() below, so the two cannot drift.

const { buildPlan, renderPlan, inferTargetRoot, InitError, ...planExports } = require('./plan');
const { applyPlan, buildManifest } = require('./apply');
const fragments = require('./fragments');
const templates = require('./templates');
const securityHooks = require('./securityHooks');

/**
 * Plan and (unless `dryRun`) perform an install.
 *
 * @param {object} opts see buildPlan; plus `dryRun` and `now`
 * @returns {{plan: object, applied: object[]|null, manifest: object|null}}
 */
/** The Automation Root steps of a plan: creating the folder the person chose, and recording its identity. */
function isAutomationRootOp(op, plan) {
  if (op.op === 'record-automation-identity') return true;
  const ap = plan.automationProject;
  return op.op === 'mkdir' && Boolean(ap && ap.createDir && ap.path) && op.to === ap.path;
}

function installPlatform(opts) {
  const plan = buildPlan(opts);
  if (opts.dryRun) return { plan, applied: null, manifest: null };

  // Phase 4: replacing an existing installation, and any install on a supported platform, runs in the
  // journalled transaction (init/txn). Where the transaction is refused (Linux, macOS, unclassified
  // filesystems), only a FRESH install may proceed on the plain path; replacing an install is refused.
  const txn = require('./txn');
  const replacing = plan.operations.some((o) => o.op === 'swap-dirs');
  const supported = txn.platformSupported(plan.toolRoot, plan.targetRoot, opts);
  if (replacing || supported) {
    if (!supported) {
      throw new InitError(`Upgrading or re-installing over an existing installation is refused here: ${txn.platformReasons(plan.toolRoot, plan.targetRoot).join('; ')}. Fresh installs are unaffected.`);
    }
    // The Automation Root the person chose is set up in its own step AFTER the transaction commits, like the
    // Security Hooks: the transaction only touches the project and the tool folder, while a new Automation Root
    // may be created outside the project. A failure here leaves the committed installation as it is.
    const rootOps = plan.operations.filter((o) => isAutomationRootOp(o, plan));
    const txnPlan = rootOps.length ? { ...plan, operations: plan.operations.filter((o) => !isAutomationRootOp(o, plan)) } : plan;
    let out;
    try {
      out = txn.run(txnPlan, { now: opts.now, attestQuiescent: opts.attestQuiescent, version: opts.version, identity: opts.identity, hooks: opts.hooks, testPlatform: opts.testPlatform, execFileSync: opts.execFileSync, heldLock: opts.heldLock });
    } catch (err) {
      if (err.name === 'TxnError') throw new InitError(`${err.message} [${err.code}]`);
      throw err;
    }
    let applied = out.applied;
    if (rootOps.length) {
      try {
        applied = [...applied, ...applyPlan({ ...plan, operations: rootOps }, {
          fs: opts.fs, now: opts.now, execFileSync: opts.execFileSync, onProgress: opts.onProgress,
        }).applied];
      } catch (err) {
        throw new InitError(
          `The installation is complete, but setting up the Automation Root failed: ${err.message}. ` +
            'Nothing of the installation was undone; run `agentic-testing automation-root establish` to finish it.',
        );
      }
    }
    return { plan, applied, manifest: out.manifest, txid: out.txid };
  }

  const { applied, manifest } = applyPlan(plan, {
    fs: opts.fs,
    now: opts.now,
    version: opts.version,
    execFileSync: opts.execFileSync,
    onProgress: opts.onProgress,
  });
  return { plan, applied, manifest };
}

module.exports = {
  installPlatform,
  buildPlan,
  renderPlan,
  applyPlan,
  buildManifest,
  inferTargetRoot,
  InitError,
  fragments,
  templates,
  securityHooks,
  ...planExports,
};
