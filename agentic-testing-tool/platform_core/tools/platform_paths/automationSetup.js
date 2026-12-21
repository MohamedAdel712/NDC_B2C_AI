// Automation Root setup — choosing, changing, adopting and confirming the one Automation Root.
//
// Plan/apply, like `init`: every plan*() decides and validates and writes NOTHING; the matching apply*() executes
// exactly that plan. The caller (CLI) shows the plan — resolved path, evidence assessment, which files are written —
// and applies it only after the person confirms (for adoption: by typing the identity it adopts).
//
// Identity models (decided by which files exist — see automationSharedIdentity.js):
//   none    no identity yet               -> set/record/establish write the SHARED + LOCAL identity (schema 2)
//   legacy  only automation_root.json     -> set/record/confirm behave exactly as before (schema 1); adopt-legacy
//                                            converts it on request, keeping its id and leaving the file untouched
//   shared  automation_identity.json      -> adopt / relocate / set-local are machine-local; switch and
//                                            refresh-evidence change the shared (Git-tracked) identity
//
// What this module writes, and where:
//   platform.config.json  automation.projectRoot      (the team's configured path; every other key left untouched)
//   <dataRoot>/automation_identity.json               (shared identity — path-free)
//   <dataRoot>/.local/automation_root.local.json      (this machine's state — Git-ignored)
//   <dataRoot>/automation_root.json                   (legacy model only, as before)
//   the new folder itself, only for `createNew` and only when it does not exist yet.
// It never writes inside an existing Automation Root, and never deletes or rewrites a legacy record.

'use strict';

const fs = require('fs');
const path = require('path');

const identity = require('./automationIdentity');
const shared = require('./automationSharedIdentity');
const evidenceLib = require('./automationEvidence');

const { AutomationRootError, CODES } = identity;
const { fold } = identity._internals;
const toPosix = (p) => String(p).split(path.sep).join('/');
const realOf = (p, fsImpl) => toPosix(identity.canonicalPath(path.resolve(p), fsImpl));

/** The value to store in config: relative to the config file's directory when possible, else absolute. */
function configuredAsFor(configPath, absRoot) {
  const rel = path.relative(path.dirname(configPath), absRoot);
  if (!rel || path.isAbsolute(rel)) return toPosix(path.resolve(absRoot)); // e.g. a different drive
  return toPosix(rel);
}

/** Where the TEAM's configured path (platform.config.json) resolves, ignoring env/argument/local overrides. */
function teamConfiguredRoot(roots, fsImpl = fs) {
  if (!roots.configPath) return null;
  let cfg;
  try { cfg = JSON.parse(fsImpl.readFileSync(roots.configPath, 'utf8')); } catch { return null; }
  const raw = cfg && cfg.automation && cfg.automation.projectRoot;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  return toPosix(path.resolve(path.dirname(roots.configPath), raw));
}

const NEXT = {
  unconfigured: 'Run `agentic-testing automation-root set --path <existing automation project>` (or `--new <folder>`).',
  unrecorded: 'Configured, but no identity is established. Reading/executing works; generating or modifying automation code is refused until you run `agentic-testing automation-root establish` (writes only to the data root).',
  'relocation-pending:legacy': 'Run `agentic-testing automation-root confirm --relocation` if this is the SAME project moved, or `agentic-testing automation-root set --path <p> --replace` for a different project.',
  'relocation-pending:shared': 'Run `agentic-testing automation-root relocate` if this is the SAME project at a new place on this machine (local only; the shared identity is untouched), or `agentic-testing automation-root switch --path <p> --reason ... --approved-by ...` for a different project.',
  invalid: 'The configured path is unsafe or unusable (see Detail). Every non-automation stage still works. Recover with `agentic-testing automation-root set --path <existing automation project>` (or `--new <folder>`).',
  missing: 'The folder does not exist. Restore it, or choose another with `agentic-testing automation-root set` (team) / `set-local` (this machine).',
  'identity-invalid': 'Repair or restore the identity file named in Detail (from Git for the shared identity), then re-run status.',
  unadopted: 'Review and adopt the shared identity on this machine: `agentic-testing automation-root adopt` (shows the evidence; you confirm by typing the identity).',
  'identity-changed': 'The team switched to a different automation project. Review the change in Git, then `agentic-testing automation-root adopt`.',
  'identity-mismatch': 'The expected identity (AGENTIC_TESTING_AUTOMATION_ROOT_ID) does not match. Check which project this environment should use.',
};

/** Read-only report of where the Automation Root stands. */
function statusReport(roots, { fs: fsImpl = fs, withEvidence = false } = {}) {
  const a = roots.automation;
  const loaded = shared.loadModel(roots.dataRoot, fsImpl);
  const report = {
    configured: a.configured,
    model: a.model || loaded.model,
    status: a.status,
    source: a.source,
    configuredAs: a.configuredAs,
    localProjectRoot: a.localProjectRoot || null,
    root: a.root,
    attemptedRoot: a.attemptedRoot || null,
    rootId: a.rootId,
    recordedPath: a.recordedPath,
    detail: a.detail,
    legacySuperseded: Boolean(a.legacySuperseded),
    configPath: roots.configPath,
    recordPath: identity.recordPath(roots.dataRoot),
    sharedPath: toPosix(shared.sharedPath(roots.dataRoot)),
    localPath: toPosix(shared.localPath(roots.dataRoot)),
    next: [],
  };
  const key = a.status === 'relocation-pending' ? `relocation-pending:${report.model === 'shared' ? 'shared' : 'legacy'}` : a.status;
  if (NEXT[key]) report.next.push(NEXT[key]);
  if (report.model === 'legacy' && a.status === 'verified') {
    report.next.push('Legacy identity (schema 1). Optional, when the team is ready: `agentic-testing automation-root adopt-legacy --dry-run` previews the multi-developer identity; it keeps this rootId and never changes the legacy file.');
  }
  if (withEvidence || a.status === 'relocation-pending' || a.status === 'unadopted') {
    if (a.root && fsImpl.existsSync(a.root)) {
      if (report.model === 'shared' && loaded.shared) {
        report.assessment = evidenceLib.assessEvidence(loaded.shared.evidence, evidenceLib.collectEvidence(a.root, { toolRoot: roots.toolRoot, fs: fsImpl }));
      } else {
        let record = null;
        try { record = identity.readRecord(roots.dataRoot, fsImpl); } catch { /* reported via status */ }
        if (record) report.evidence = identity.compareEvidence(record.evidence, identity.computeEvidence(a.root, { fs: fsImpl }));
      }
    }
  }
  return report;
}

/** Structural checks + evidence for a candidate path. Shared by every shared-model plan. */
function inspectTarget(roots, target, cwd, fsImpl) {
  const refusals = [];
  const warnings = [];
  const abs = path.resolve(cwd || process.cwd(), target);
  const cand = identity.inspectCandidate(abs, { toolRoot: roots.toolRoot, dataRoot: roots.dataRoot, fs: fsImpl });
  for (const p of cand.problems) refusals.push(`${cand.path} ${p}.`);
  for (const w of cand.warnings) warnings.push(`${cand.path} ${w}.`);
  if (!cand.exists) refusals.push(`${cand.path} does not exist.`);
  return { abs, cand, refusals, warnings };
}

/** Refusals for an assessment: contradictions always; weak unless explicitly accepted. */
function assessmentRefusals(assessment, { acceptWeak = false, acceptContradictions = [] } = {}) {
  const out = [];
  const unaccepted = (assessment.contradictions || []).filter((c) => !acceptContradictions.includes(c.signal));
  if (unaccepted.length) {
    out.push(
      `The evidence CONTRADICTS the shared identity: ${unaccepted.map((c) => `${c.signal} (recorded ${c.recorded}; now ${c.now})`).join('; ')}. ` +
        'If this is a legitimate change to the SAME project (git remote migration, Maven/project rename, repository restructuring), ' +
        'record it for the team first: `agentic-testing automation-root refresh-evidence --accept-contradiction ' +
        `${unaccepted.map((c) => c.signal).join(',')} --reason "..." --approved-by "..."\` (a reviewed, Git-tracked change). ` +
        'If it is a DIFFERENT project, use `automation-root switch`.',
    );
  } else if (assessment.quality === 'weak' && !acceptWeak) {
    out.push('The evidence is only WEAK (nothing project-specific agrees — e.g. only the folder layout or a repository shared with the platform). Review it, and if you are sure, re-run with --accept-weak-evidence.');
  }
  return out;
}

const dataRootChecks = (roots) => (roots.configPath ? [] : ['There is no platform.config.json — run `agentic-testing init` first.']);
const overrideChecks = (roots) => ((roots.automation.source === 'env' || roots.automation.source === 'argument')
  ? ['AGENTIC_TESTING_AUTOMATION_ROOT (or an explicit override) is active for this process — unset it first; identity changes are never made through an override.']
  : []);

// -------------------------------------------------------------------------------------------------
// set / record / confirm (all models)
// -------------------------------------------------------------------------------------------------

/**
 * Decide — and validate — a change to the team's configured Automation Root. Writes nothing.
 *
 * @param {Object} o
 * @param {Object} o.roots        resolveRoots() result
 * @param {string} o.target       path chosen by the person (resolved against `o.cwd`)
 * @param {string} [o.cwd]        base for a relative `target`; default process.cwd()
 * @param {boolean} [o.createNew] create `target` (must not exist or be empty)
 * @param {'relocation'|'replace'|null} [o.rebind]  required when an identity is already recorded for another location
 * @returns {object} plan; `plan.refusals` non-empty means it must not be applied
 */
function planSetRoot(o) {
  const fsImpl = o.fs || fs;
  const { roots } = o;
  const refusals = [];
  const warnings = [];

  if (!roots.configPath) {
    refusals.push('There is no platform.config.json to hold the setting — run `agentic-testing init` first.');
  }
  if (roots.automation.source === 'env' || roots.automation.source === 'argument') {
    refusals.push('AGENTIC_TESTING_AUTOMATION_ROOT (or an explicit override) is active for this process — unset it first. The configured value in platform.config.json is the one setting that is changed here.');
  }
  if (typeof o.target !== 'string' || !o.target.trim()) {
    refusals.push('No path given (use --path <existing project> or --new <folder>).');
    return { refusals, warnings };
  }

  const abs = path.resolve(o.cwd || process.cwd(), o.target);
  const cand = identity.inspectCandidate(abs, { toolRoot: roots.toolRoot, dataRoot: roots.dataRoot, fs: fsImpl });
  for (const p of cand.problems) refusals.push(`${cand.path} ${p}.`);
  for (const w of cand.warnings) warnings.push(`${cand.path} ${w}.`);

  let createDir = false;
  if (o.createNew) {
    if (cand.exists && cand.empty === false) refusals.push(`${cand.path} already exists and is not empty — it looks like an existing project; use --path to select it instead of --new.`);
    createDir = !cand.exists;
  } else if (!cand.exists) {
    refusals.push(`${cand.path} does not exist. Use --new to create a new folder, or give the path of an existing automation project.`);
  }

  const loaded = shared.loadModel(roots.dataRoot, fsImpl);
  let record = null;
  if (loaded.model === 'legacy') {
    try {
      record = identity.readRecord(roots.dataRoot, fsImpl);
    } catch (err) {
      refusals.push(err.message);
    }
  }
  if (loaded.error) refusals.push(loaded.error);

  let identityAction = 'record-new';
  let comparison = null;
  let assessment = null;
  let previousRootId = record ? record.rootId : null;
  let previousLocation = record ? record.lastKnownRealPath : null;
  if (loaded.model === 'shared' && loaded.shared) {
    // Shared model: the team path may change; this machine's adoption follows only as a confirmed local relocation.
    previousRootId = loaded.shared.automationRootId;
    if (!loaded.local) {
      refusals.push(`The shared identity ${previousRootId} is not adopted on this machine — run \`automation-root adopt\` first.`);
    } else {
      previousLocation = loaded.local.lastVerifiedRealPath;
      if (fold(cand.realPath) === fold(loaded.local.lastVerifiedRealPath)) {
        identityAction = 'none';
      } else if (o.rebind === 'replace') {
        refusals.push('A DIFFERENT automation project needs a new identity: use `automation-root switch --path <p> --reason "..." --approved-by "..."`.');
      } else if (o.rebind === 'relocation') {
        identityAction = 'local-relocate';
        if (cand.exists) {
          assessment = evidenceLib.assessEvidence(loaded.shared.evidence, evidenceLib.collectEvidence(abs, { toolRoot: roots.toolRoot, fs: fsImpl }));
          refusals.push(...assessmentRefusals(assessment, { acceptWeak: o.acceptWeak }));
        }
      } else {
        refusals.push(`This machine verified ${previousRootId} at ${loaded.local.lastVerifiedRealPath}, and ${cand.realPath} is a different location. State what this is: --relocation (the SAME project moved) or use \`switch\` for a DIFFERENT project.`);
      }
    }
  } else if (record) {
    const same = fold(cand.realPath) === fold(record.lastKnownRealPath);
    if (same) {
      identityAction = 'none';
    } else {
      comparison = cand.exists ? identity.compareEvidence(record.evidence, identity.computeEvidence(abs, { fs: fsImpl })) : null;
      if (o.rebind === 'relocation' || o.rebind === 'replace') {
        identityAction = o.rebind;
        if (o.rebind === 'relocation' && comparison && comparison.assessment === 'likely-different') {
          warnings.push(`The content evidence says this looks like a DIFFERENT project (${JSON.stringify(comparison.buckets)}; git roots: ${comparison.gitRootCommits}). You are declaring it the same project moved — only do that if it is.`);
        }
      } else {
        refusals.push(
          `An identity is recorded for ${record.rootId} at ${record.lastKnownRealPath}, and ${cand.realPath} is a different location. ` +
            'State what this is: --relocation (the SAME project, moved or re-cloned — keeps its identity) or --replace (a DIFFERENT project — gets a new identity; the old one stays in the history).',
        );
      }
    }
  } else if (o.rebind) {
    warnings.push('No identity is established yet, so --relocation/--replace has no effect; a new identity will be established.');
  }

  const configuredAs = roots.configPath ? configuredAsFor(roots.configPath, abs) : null;
  // `configuredAs` holds the TEAM value for both sources ('local' only replaces it for this developer).
  const currentConfigured = roots.automation.source === 'config' || roots.automation.source === 'local' ? roots.automation.configuredAs : null;

  return {
    refusals,
    warnings,
    model: loaded.model,
    target: toPosix(abs),
    realPath: cand.realPath,
    createDir,
    configuredAs,
    configChange: configuredAs !== currentConfigured,
    previousConfiguredAs: currentConfigured,
    identityAction,
    previousRootId,
    previousLocation,
    comparison,
    assessment,
    configPath: roots.configPath,
    dataRoot: roots.dataRoot,
    toolRoot: roots.toolRoot,
  };
}

/** Writes `automation.projectRoot` into the config, leaving every other key and the file's line endings alone. */
function writeConfigValue(configPath, value, fsImpl = fs) {
  const raw = fsImpl.readFileSync(configPath, 'utf8');
  const crlf = raw.includes('\r\n');
  const config = JSON.parse(raw);
  config.automation = { ...(config.automation || {}), projectRoot: value };
  let out = `${JSON.stringify(config, null, 2)}\n`;
  if (crlf) out = out.replace(/\n/g, '\r\n');
  const tmp = `${configPath}.${process.pid}.tmp`;
  fsImpl.writeFileSync(tmp, out, 'utf8');
  fsImpl.renameSync(tmp, configPath);
}

/**
 * Execute a plan from planSetRoot(). Order: create the folder → record/rebind the identity → write the config.
 * If a later step fails the earlier ones leave the system in a fail-closed state (a config/record mismatch reads as
 * `relocation-pending`), never a silently accepted one.
 */
function applySetRoot(plan, { now, by = null, fs: fsImpl = fs }) {
  if (plan.refusals && plan.refusals.length) {
    throw new AutomationRootError(`Refusing to apply: ${plan.refusals.join(' ')}`, CODES.INVALID_CANDIDATE);
  }
  if (!(now instanceof Date)) throw new TypeError('applySetRoot requires `now` (a Date).');
  const done = [];
  if (plan.createDir) {
    fsImpl.mkdirSync(plan.target, { recursive: true });
    done.push(`created ${plan.target}`);
  }
  if (plan.identityAction === 'record-new') {
    // New identities are always the multi-developer model (shared + machine-local).
    const ev = evidenceLib.collectEvidence(plan.target, { toolRoot: plan.toolRoot, now, fs: fsImpl });
    const rec = shared.establish({ dataRoot: plan.dataRoot, rootPath: plan.target, configuredAs: plan.configuredAs, evidence: ev, now, by, fs: fsImpl });
    done.push(`established identity ${rec.shared.automationRootId} (shared: ${toPosix(shared.sharedPath(plan.dataRoot))}; this machine: ${toPosix(shared.localPath(plan.dataRoot))})`);
  } else if (plan.identityAction === 'relocation' || plan.identityAction === 'replace') {
    const { record } = identity.rebindIdentity({
      dataRoot: plan.dataRoot, rootPath: plan.target, configuredAs: plan.configuredAs, mode: plan.identityAction, now, fs: fsImpl,
    });
    done.push(`${plan.identityAction === 'relocation' ? 'confirmed relocation of' : 'replaced identity with'} ${record.rootId}`);
  } else if (plan.identityAction === 'local-relocate') {
    shared.relocate({ dataRoot: plan.dataRoot, rootPath: plan.target, now, assessment: plan.assessment, localProjectRoot: null, reason: 'team path changed (set --relocation)', fs: fsImpl });
    done.push(`confirmed on this machine: ${plan.previousRootId} is at ${plan.target}`);
  }
  if (plan.configChange) {
    writeConfigValue(plan.configPath, plan.configuredAs, fsImpl);
    done.push(`set automation.projectRoot = "${plan.configuredAs}" in ${toPosix(plan.configPath)}`);
  }
  return done;
}

// -------------------------------------------------------------------------------------------------
// Shared model: adopt / relocate / set-local (machine-local only)
// -------------------------------------------------------------------------------------------------

/** localProjectRoot to store: the target when it differs from where the team's configured path resolves. */
function localOverrideFor(roots, abs, fsImpl) {
  const team = teamConfiguredRoot(roots, fsImpl);
  return team && fold(realOf(team, fsImpl)) === fold(realOf(abs, fsImpl)) ? null : toPosix(abs);
}

/**
 * First-time adoption of the shared identity on this machine. Confirmation is the identity itself (the CLI asks the
 * person to type it); a generic yes is never enough.
 */
function planAdopt({ roots, target, cwd, acceptWeak = false, fs: fsImpl = fs }) {
  const refusals = [...dataRootChecks(roots), ...overrideChecks(roots)];
  const warnings = [];
  const loaded = shared.loadModel(roots.dataRoot, fsImpl);
  if (loaded.model === 'legacy') return { refusals: [...refusals, 'This project uses the legacy identity (automation_root.json). Use `automation-root adopt-legacy` to convert it (opt-in; keeps its rootId).'], warnings };
  if (loaded.model === 'none') return { refusals: [...refusals, 'No shared identity exists yet — use `automation-root establish`.'], warnings };
  if (loaded.error) return { refusals: [...refusals, loaded.error], warnings };
  const t = target || roots.automationProjectRoot || teamConfiguredRoot(roots, fsImpl);
  if (!t) return { refusals: [...refusals, 'No path to adopt — pass --path <automation project>.'], warnings };
  const insp = inspectTarget(roots, t, cwd, fsImpl);
  refusals.push(...insp.refusals);
  warnings.push(...insp.warnings);
  const rootId = loaded.shared.automationRootId;
  if (loaded.local && loaded.local.automationRootId === rootId && fold(insp.cand.realPath) === fold(loaded.local.lastVerifiedRealPath)) {
    refusals.push(`${rootId} is already adopted and verified at ${insp.cand.realPath} on this machine.`);
  } else if (loaded.local && loaded.local.automationRootId === rootId) {
    refusals.push(`${rootId} is already adopted on this machine (at ${loaded.local.lastVerifiedRealPath}). For a new location use \`automation-root relocate\`.`);
  }
  let assessment = null;
  if (!insp.refusals.length) {
    assessment = evidenceLib.assessEvidence(loaded.shared.evidence, evidenceLib.collectEvidence(insp.abs, { toolRoot: roots.toolRoot, fs: fsImpl }));
    refusals.push(...assessmentRefusals(assessment, { acceptWeak }));
    if (assessment.quality === 'weak' && acceptWeak) assessment.acceptedWeak = true;
  }
  return {
    action: loaded.local ? 're-adopt' : 'adopt',
    refusals,
    warnings,
    rootId,
    previousRootId: loaded.local ? loaded.local.automationRootId : null,
    target: toPosix(insp.abs),
    realPath: insp.cand.realPath,
    localProjectRoot: localOverrideFor(roots, insp.abs, fsImpl),
    assessment,
    writes: [toPosix(shared.localPath(roots.dataRoot))],
    dataRoot: roots.dataRoot,
  };
}

function applyAdopt(plan, { now, by = null, fs: fsImpl = fs }) {
  if (plan.refusals.length) throw new AutomationRootError(`Refusing to apply: ${plan.refusals.join(' ')}`, CODES.NOT_ADOPTED);
  shared.adopt({ dataRoot: plan.dataRoot, rootPath: plan.target, now, by, assessment: plan.assessment, localProjectRoot: plan.localProjectRoot, fs: fsImpl });
  return [`adopted ${plan.rootId} on this machine at ${plan.target}${plan.localProjectRoot ? ' (machine-local path override)' : ''} — wrote ${plan.writes.join(', ')} only`];
}

/** The SAME project at a new place on THIS machine (or a per-developer path). Never touches the shared identity. */
function planRelocate({ roots, target, cwd, acceptWeak = false, clearLocal = false, fs: fsImpl = fs }) {
  const refusals = [...dataRootChecks(roots), ...overrideChecks(roots)];
  const warnings = [];
  const loaded = shared.loadModel(roots.dataRoot, fsImpl);
  if (loaded.model !== 'shared') return { refusals: [...refusals, `relocate/set-local apply to the multi-developer identity; this project uses the ${loaded.model === 'legacy' ? 'legacy identity — use `confirm --relocation`' : 'no identity yet — use `establish`'}.`], warnings };
  if (loaded.error) return { refusals: [...refusals, loaded.error], warnings };
  const rootId = loaded.shared.automationRootId;
  if (!loaded.local || loaded.local.automationRootId !== rootId) {
    return { refusals: [...refusals, `${rootId} is not adopted on this machine — use \`automation-root adopt\`.`], warnings };
  }
  const t = clearLocal ? teamConfiguredRoot(roots, fsImpl) : (target || roots.automationProjectRoot);
  if (!t) return { refusals: [...refusals, 'No path given — pass --path <automation project>.'], warnings };
  const insp = inspectTarget(roots, t, cwd, fsImpl);
  refusals.push(...insp.refusals);
  warnings.push(...insp.warnings);
  const localProjectRoot = clearLocal ? null : localOverrideFor(roots, insp.abs, fsImpl);
  const samePlace = fold(insp.cand.realPath) === fold(loaded.local.lastVerifiedRealPath);
  if (samePlace && (loaded.local.localProjectRoot || null) === localProjectRoot) {
    refusals.push(`${rootId} is already verified at ${insp.cand.realPath} on this machine — nothing to change.`);
  }
  let assessment = null;
  if (!insp.refusals.length) {
    assessment = evidenceLib.assessEvidence(loaded.shared.evidence, evidenceLib.collectEvidence(insp.abs, { toolRoot: roots.toolRoot, fs: fsImpl }));
    refusals.push(...assessmentRefusals(assessment, { acceptWeak }));
    if (assessment.quality === 'weak' && acceptWeak) assessment.acceptedWeak = true;
  }
  return {
    action: clearLocal ? 'local-path-cleared' : (localProjectRoot ? 'local-path-set' : 'relocated'),
    refusals,
    warnings,
    rootId,
    from: loaded.local.lastVerifiedRealPath,
    target: toPosix(insp.abs),
    realPath: insp.cand.realPath,
    localProjectRoot,
    assessment,
    writes: [toPosix(shared.localPath(roots.dataRoot))],
    dataRoot: roots.dataRoot,
  };
}

function applyRelocate(plan, { now, reason = null, fs: fsImpl = fs }) {
  if (plan.refusals.length) throw new AutomationRootError(`Refusing to apply: ${plan.refusals.join(' ')}`, CODES.RELOCATION_UNCONFIRMED);
  shared.relocate({ dataRoot: plan.dataRoot, rootPath: plan.target, now, assessment: plan.assessment, localProjectRoot: plan.localProjectRoot, event: plan.action, reason, fs: fsImpl });
  return [`${plan.action}: ${plan.rootId} is at ${plan.target} on this machine — wrote ${plan.writes.join(', ')} only (the shared identity is unchanged)`];
}

// -------------------------------------------------------------------------------------------------
// Shared model: switch / refresh-evidence (Git-tracked changes, named approval)
// -------------------------------------------------------------------------------------------------

function planSwitch({ roots, target, cwd, reason, approvedBy, fs: fsImpl = fs }) {
  const refusals = [...dataRootChecks(roots), ...overrideChecks(roots)];
  const warnings = [];
  if (!reason || !String(reason).trim()) refusals.push('A reason is required (--reason "...").');
  if (!approvedBy || !String(approvedBy).trim()) refusals.push('A named approval is required (--approved-by "...").');
  const loaded = shared.loadModel(roots.dataRoot, fsImpl);
  if (loaded.model === 'legacy') return { refusals: [...refusals, 'This project uses the legacy identity. Use `automation-root set --path <p> --replace` (legacy), or convert first with `adopt-legacy`.'], warnings };
  if (loaded.model === 'none') return { refusals: [...refusals, 'No identity exists yet — use `automation-root set` or `establish`.'], warnings };
  if (loaded.error) return { refusals: [...refusals, loaded.error], warnings };
  if (!target) return { refusals: [...refusals, 'No path given — pass --path <the other automation project>.'], warnings };
  const insp = inspectTarget(roots, target, cwd, fsImpl);
  refusals.push(...insp.refusals);
  warnings.push(...insp.warnings);
  if (loaded.local && fold(insp.cand.realPath) === fold(loaded.local.lastVerifiedRealPath)) {
    refusals.push(`${insp.cand.realPath} is where ${loaded.shared.automationRootId} is already verified — switching needs a DIFFERENT project.`);
  }
  let evidence = null;
  if (!insp.refusals.length) {
    evidence = evidenceLib.collectEvidence(insp.abs, { toolRoot: roots.toolRoot, fs: fsImpl });
    const a = evidenceLib.assessEvidence(loaded.shared.evidence, evidence);
    if (!a.contradictions.length && a.quality === 'strong') {
      warnings.push(`The evidence suggests this is the SAME project as ${loaded.shared.automationRootId} (${a.supporting.join('; ')}). If it only moved, use \`relocate\` instead — switching retires the identity for the whole team.`);
    }
  }
  return {
    action: 'switch',
    refusals,
    warnings,
    previousRootId: loaded.shared.automationRootId,
    target: toPosix(insp.abs),
    realPath: insp.cand.realPath,
    configuredAs: roots.configPath ? configuredAsFor(roots.configPath, insp.abs) : null,
    evidence,
    reason,
    approvedBy,
    writes: [toPosix(shared.sharedPath(roots.dataRoot)), toPosix(roots.configPath || ''), toPosix(shared.localPath(roots.dataRoot))],
    dataRoot: roots.dataRoot,
    configPath: roots.configPath,
  };
}

function applySwitch(plan, { now, fs: fsImpl = fs }) {
  if (plan.refusals.length) throw new AutomationRootError(`Refusing to apply: ${plan.refusals.join(' ')}`, CODES.INVALID_CANDIDATE);
  const { shared: rec } = shared.switchIdentity({
    dataRoot: plan.dataRoot, rootPath: plan.target, configuredAs: plan.configuredAs, evidence: { ...plan.evidence, computedAt: now.toISOString() },
    now, approvedBy: plan.approvedBy, reason: plan.reason, fs: fsImpl,
  });
  writeConfigValue(plan.configPath, plan.configuredAs, fsImpl);
  return [
    `switched: new identity ${rec.automationRootId}; ${plan.previousRootId} retired into previousIdentities (approved by ${plan.approvedBy})`,
    `set automation.projectRoot = "${plan.configuredAs}"; adopted on this machine. Every other developer sees identity-changed until they adopt.`,
  ];
}

function planRefreshEvidence({ roots, reason, approvedBy, acceptContradictions = [], fs: fsImpl = fs }) {
  const refusals = [...dataRootChecks(roots), ...overrideChecks(roots)];
  if (!reason || !String(reason).trim()) refusals.push('A reason is required (--reason "...").');
  if (!approvedBy || !String(approvedBy).trim()) refusals.push('A named approval is required (--approved-by "...").');
  const loaded = shared.loadModel(roots.dataRoot, fsImpl);
  if (loaded.model !== 'shared' || loaded.error) return { refusals: [...refusals, loaded.error || 'refresh-evidence applies to the multi-developer identity only.'], warnings: [] };
  if (roots.automation.status !== 'verified') {
    return { refusals: [...refusals, `The identity must be verified on this machine first (status: ${roots.automation.status}). For a moved project: relocate; on a new machine: adopt.`], warnings: [] };
  }
  const current = evidenceLib.collectEvidence(roots.automationProjectRoot, { toolRoot: roots.toolRoot, fs: fsImpl });
  const assessment = evidenceLib.assessEvidence(loaded.shared.evidence, current);
  const listed = assessment.contradictions.map((c) => c.signal);
  const extra = acceptContradictions.filter((s) => !listed.includes(s));
  if (extra.length) refusals.push(`--accept-contradiction names signals that do not contradict: ${extra.join(', ')}.`);
  const unaccepted = assessment.contradictions.filter((c) => !acceptContradictions.includes(c.signal));
  if (unaccepted.length) {
    refusals.push(
      `The evidence contradicts the recorded evidence: ${unaccepted.map((c) => `${c.signal} (recorded ${c.recorded}; now ${c.now})`).join('; ')}. ` +
        `After reviewing that this is still the SAME project, accept each explicitly: --accept-contradiction ${unaccepted.map((c) => c.signal).join(',')}. ` +
        'For a DIFFERENT project use `switch`.',
    );
  }
  return {
    action: 'refresh-evidence',
    refusals,
    warnings: [],
    rootId: loaded.shared.automationRootId,
    assessment,
    evidence: current,
    acceptContradictions,
    reason,
    approvedBy,
    writes: [toPosix(shared.sharedPath(roots.dataRoot))],
    dataRoot: roots.dataRoot,
  };
}

function applyRefreshEvidence(plan, { now, fs: fsImpl = fs }) {
  if (plan.refusals.length) throw new AutomationRootError(`Refusing to apply: ${plan.refusals.join(' ')}`, CODES.IDENTITY_MISMATCH);
  shared.refreshEvidence({
    dataRoot: plan.dataRoot, evidence: { ...plan.evidence, computedAt: now.toISOString() }, now, approvedBy: plan.approvedBy, reason: plan.reason,
    acceptedContradictions: plan.acceptContradictions, fs: fsImpl,
  });
  return [`refreshed the shared evidence for ${plan.rootId} (same identity; accepted: ${plan.acceptContradictions.join(', ') || 'none'}; approved by ${plan.approvedBy}). Commit ${plan.writes[0]} for the team.`];
}

// -------------------------------------------------------------------------------------------------
// Legacy → multi-developer (opt-in)
// -------------------------------------------------------------------------------------------------

function planAdoptLegacy({ roots, by, fs: fsImpl = fs }) {
  const refusals = [...dataRootChecks(roots), ...overrideChecks(roots)];
  const warnings = [];
  if (!by || !String(by).trim()) refusals.push('Name who adopts it (--by "...").');
  const loaded = shared.loadModel(roots.dataRoot, fsImpl);
  if (loaded.model === 'shared') return { refusals: [...refusals, 'A shared identity already exists — nothing to adopt.'], warnings };
  if (loaded.model === 'none') return { refusals: [...refusals, `No legacy ${identity.RECORD_FILENAME} exists — use \`establish\`.`], warnings };
  let legacy;
  try { legacy = identity.readRecord(roots.dataRoot, fsImpl); } catch (err) { return { refusals: [...refusals, err.message], warnings }; }
  if (roots.automation.status !== 'verified') {
    refusals.push(`The legacy identity must be verified first (status: ${roots.automation.status}). Confirm a pending relocation with \`automation-root confirm --relocation\`.`);
  }
  const root = roots.automationProjectRoot;
  const evidence = root && !refusals.length ? evidenceLib.collectEvidence(root, { toolRoot: roots.toolRoot, fs: fsImpl }) : null;
  return {
    action: 'adopt-legacy',
    refusals,
    warnings,
    rootId: legacy.rootId,
    target: root,
    configuredAs: roots.automation.configuredAs,
    evidence,
    legacyFile: toPosix(identity.recordPath(roots.dataRoot)),
    legacyRecordSha256: shared.sha256File(identity.recordPath(roots.dataRoot), fsImpl),
    writes: [toPosix(shared.sharedPath(roots.dataRoot)), toPosix(shared.localPath(roots.dataRoot))],
    by,
    dataRoot: roots.dataRoot,
  };
}

function applyAdoptLegacy(plan, { now, fs: fsImpl = fs }) {
  if (plan.refusals.length) throw new AutomationRootError(`Refusing to apply: ${plan.refusals.join(' ')}`, CODES.IDENTITY_INVALID);
  const before = shared.sha256File(identity.recordPath(plan.dataRoot), fsImpl);
  const res = shared.adoptLegacy({ dataRoot: plan.dataRoot, rootPath: plan.target, configuredAs: plan.configuredAs, evidence: { ...plan.evidence, computedAt: now.toISOString() }, now, by: plan.by, fs: fsImpl });
  const after = shared.sha256File(identity.recordPath(plan.dataRoot), fsImpl);
  if (before !== after) throw new AutomationRootError('The legacy record changed during adoption — stop and investigate.', CODES.IDENTITY_INVALID);
  return [
    `adopted the legacy identity ${res.shared.automationRootId} into ${plan.writes[0]} (shared, path-free) and ${plan.writes[1]} (this machine)`,
    `${plan.legacyFile} was not modified (sha256 ${after}); it is kept for audit and no longer used for decisions.`,
  ];
}

module.exports = {
  configuredAsFor,
  teamConfiguredRoot,
  statusReport,
  planSetRoot,
  applySetRoot,
  writeConfigValue,
  planAdopt,
  applyAdopt,
  planRelocate,
  applyRelocate,
  planSwitch,
  applySwitch,
  planRefreshEvidence,
  applyRefreshEvidence,
  planAdoptLegacy,
  applyAdoptLegacy,
  assessmentRefusals,
};
