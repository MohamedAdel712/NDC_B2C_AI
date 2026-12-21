// Automation Root identity — WHICH automation project the platform has been told to use, and whether the
// path it resolves to today is still that project.
//
// Two files, two jobs, one source of truth for each:
//   platform.config.json  automation.projectRoot   WHERE the automation project is (the only place a path is
//                                                  configured; survives upgrades — init preserves it).
//   <dataRoot>/automation_root.json                WHICH project it is: a stable `rootId`, the last location
//                                                  confirmed for it, supporting content evidence, and a history
//                                                  of every relocation or replacement.
//
// The record lives in the data root, never inside the Automation Root: recording an identity must not touch the
// automation project (it is the user's code and is add-only for the platform).
//
// WHAT THE PATH CHECK DOES: a configured/overridden path that differs from the recorded location is NOT trusted —
// the status becomes `relocation-pending` and every automation operation refuses until a human confirms it
// (`agentic-testing automation-root confirm|set`). Content evidence (file layout, root git commits) is computed
// and shown at that moment as SUPPORTING information only; it never decides identity and never auto-accepts a path.
//
// This module depends only on node built-ins, so platform_paths/paths.js can use it without a cycle.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const RECORD_FILENAME = 'automation_root.json';
const RECORD_SCHEMA = 1;
const EVIDENCE_ALGORITHM = 'sha256:path+size+content(<=1MiB)';

const CODES = Object.freeze({
  NOT_CONFIGURED: 'AUTOMATION_ROOT_NOT_CONFIGURED',
  RELOCATION_UNCONFIRMED: 'AUTOMATION_ROOT_RELOCATION_UNCONFIRMED',
  MISSING: 'AUTOMATION_ROOT_MISSING',
  IDENTITY_INVALID: 'AUTOMATION_ROOT_IDENTITY_INVALID',
  INVALID_CANDIDATE: 'AUTOMATION_ROOT_INVALID',
  // Multi-developer model (automationSharedIdentity.js)
  NOT_ADOPTED: 'AUTOMATION_ROOT_NOT_ADOPTED',
  IDENTITY_CHANGED: 'AUTOMATION_ROOT_IDENTITY_CHANGED',
  IDENTITY_MISMATCH: 'AUTOMATION_ROOT_IDENTITY_MISMATCH',
  IDENTITY_NOT_ESTABLISHED: 'AUTOMATION_ROOT_IDENTITY_NOT_ESTABLISHED',
});

/** Default code location (this file's installation). In plugin mode it is NOT the project; it is refused as a root. */
const CODE_ROOT = path.resolve(__dirname, '..', '..', '..');

class AutomationRootError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'AutomationRootError';
    this.code = code;
  }
}

// Directories that are build output or tooling state, never part of a project's identity.
const EVIDENCE_SKIP_DIRS = new Set([
  '.git', 'node_modules', 'target', 'build', 'dist', 'out', '.idea', '.vscode', '.gradle', '.mvn',
  'allure-results', 'allure-report', 'extent-reports', 'test-output', 'playwright-report', 'test-results',
  'surefire-reports', 'performanceReport', 'execution-summary', '__pycache__', '.pytest_cache',
]);

const toPosix = (p) => String(p).split(path.sep).join('/');
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
// Windows and (default) macOS volumes are case-insensitive; comparing case-folded avoids a false "different root".
const fold = (p) => (process.platform === 'win32' || process.platform === 'darwin' ? String(p).toLowerCase() : String(p));

/** realpath of the deepest existing ancestor, with the not-yet-existing remainder appended. */
function canonicalPath(p, fsImpl = fs) {
  const start = path.resolve(p);
  let current = start;
  const rest = [];
  for (;;) {
    try {
      const real = (fsImpl.realpathSync.native || fsImpl.realpathSync)(current);
      return path.join(real, ...rest.slice().reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return start;
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

function relIn(base, target) {
  const rel = path.relative(fold(path.resolve(base)), fold(path.resolve(target)));
  if (rel === '') return '.';
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel;
}

/** Is `a` equal to, inside, or an ancestor of `b`? */
function related(a, b) {
  return relIn(a, b) !== null || relIn(b, a) !== null;
}

// -------------------------------------------------------------------------------------------------
// Candidate validation (used by onboarding, `set`, and the resolver's structural checks)
// -------------------------------------------------------------------------------------------------

/**
 * Structural safety of a proposed Automation Root. Pure inspection — creates and writes nothing.
 * `problems` are refusals; `warnings` are shown to the person confirming.
 */
function inspectCandidate(candidate, { toolRoot, dataRoot, codeRoot = CODE_ROOT, fs: fsImpl = fs } = {}) {
  const resolved = path.resolve(candidate);
  const real = canonicalPath(resolved, fsImpl);
  const problems = [];
  const warnings = [];

  if (path.parse(real).root === real) problems.push('is a filesystem root');
  const home = canonicalPath(os.homedir(), fsImpl);
  if (fold(home) === fold(real)) problems.push('is the home directory');

  // The platform's code location is separate from the Tool/data root when the platform runs from elsewhere (an
  // isolated test, or a plugin cache): it is never a valid automation project either.
  if (codeRoot && !(toolRoot && fold(canonicalPath(codeRoot, fsImpl)) === fold(canonicalPath(toolRoot, fsImpl)))) {
    const codeReal = canonicalPath(codeRoot, fsImpl);
    const codeDir = path.join(codeReal, 'platform_core');
    if (relIn(real, codeReal) !== null || relIn(codeDir, real) !== null) {
      problems.push(`overlaps the platform code location (${toPosix(codeReal)}) — the automation project is never the platform's own code`);
    }
  }
  for (const [label, base] of [['Tool Root', toolRoot], ['data root', dataRoot]]) {
    if (!base) continue;
    const baseReal = canonicalPath(base, fsImpl);
    if (related(resolved, base) || related(real, baseReal)) {
      problems.push(`overlaps the ${label} (${toPosix(path.resolve(base))}) — the automation project is a separate project, never part of or around the platform`);
    }
  }

  let exists = false;
  let isDirectory = false;
  let isSymlink = false;
  let empty = null;
  try {
    const lst = fsImpl.lstatSync(resolved);
    exists = true;
    isSymlink = lst.isSymbolicLink();
    isDirectory = fsImpl.statSync(resolved).isDirectory();
  } catch { /* does not exist */ }
  if (exists && !isDirectory) problems.push('exists but is not a directory');
  if (isSymlink) warnings.push(`is a symbolic link/junction — it resolves to ${toPosix(real)}; that real location is what is recorded and checked`);
  if (exists && isDirectory) {
    try { empty = fsImpl.readdirSync(resolved).length === 0; } catch { empty = null; }
  }

  return {
    ok: problems.length === 0,
    problems,
    warnings,
    path: toPosix(resolved),
    realPath: toPosix(real),
    exists,
    isDirectory,
    isSymlink,
    empty,
    isGitRepo: exists && fsImpl.existsSync(path.join(resolved, '.git')),
  };
}

// -------------------------------------------------------------------------------------------------
// Supporting evidence
// -------------------------------------------------------------------------------------------------

function gitRootCommits(root, exec = execFileSync) {
  try {
    const out = exec('git', ['-C', root, 'rev-list', '--max-parents=0', 'HEAD'], {
      encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const list = String(out).split(/\s+/).filter(Boolean).sort();
    return list.length ? list : null;
  } catch {
    return null; // not a repository, git missing, or no commits — "unknown", not "different"
  }
}

/**
 * A content fingerprint of the project at `root`: every file path and size, plus a content hash for files up to
 * 1 MiB (budgeted), grouped by top-level directory. SUPPORTING EVIDENCE ONLY — a project legitimately changes, so
 * this can only ever say "looks the same" or "looks different", never "is the same".
 */
function computeEvidence(root, opts = {}) {
  const fsImpl = opts.fs || fs;
  const maxEntries = opts.maxEntries || 100000;
  const maxHashFiles = opts.maxHashFiles || 20000;
  const maxHashBytes = opts.maxHashBytes || (1 << 20);

  const byBucket = new Map();
  let fileCount = 0;
  let hashedFiles = 0;
  let truncated = false;
  const stack = [path.resolve(root)];
  const base = path.resolve(root);

  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fsImpl.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue; // never follow links while fingerprinting
      if (entry.isDirectory()) {
        if (!EVIDENCE_SKIP_DIRS.has(entry.name)) stack.push(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      if (fileCount >= maxEntries) { truncated = true; continue; }
      const rel = toPosix(path.relative(base, abs));
      let size = 0;
      let digest = '-';
      try {
        size = fsImpl.statSync(abs).size;
        if (size <= maxHashBytes && hashedFiles < maxHashFiles) {
          digest = sha256(fsImpl.readFileSync(abs).toString('utf8').replace(/\r\n?/g, '\n'));
          hashedFiles += 1;
        }
      } catch { continue; }
      fileCount += 1;
      const bucket = rel.includes('/') ? rel.split('/')[0] : '.';
      if (!byBucket.has(bucket)) byBucket.set(bucket, []);
      byBucket.get(bucket).push(`${rel}\t${size}\t${digest}`);
    }
  }

  const buckets = {};
  const allLines = [];
  const allPaths = [];
  for (const name of Array.from(byBucket.keys()).sort()) {
    const lines = byBucket.get(name).sort();
    buckets[name] = { count: lines.length, digest: sha256(lines.join('\n')) };
    for (const l of lines) { allLines.push(l); allPaths.push(l.split('\t')[0]); }
  }

  return {
    algorithm: EVIDENCE_ALGORITHM,
    fileCount,
    truncated,
    hashedFiles,
    pathsDigest: sha256(allPaths.join('\n')),
    contentDigest: sha256(allLines.join('\n')),
    buckets,
    gitRootCommits: gitRootCommits(base, opts.execFileSync),
  };
}

/** How the evidence now compares with the evidence recorded earlier. Advisory — see computeEvidence(). */
function compareEvidence(previous, current) {
  if (!previous || !current) {
    return { assessment: 'no-evidence', advisory: true, detail: 'no recorded evidence to compare against' };
  }
  let git = 'unknown';
  if (previous.gitRootCommits && current.gitRootCommits) {
    git = previous.gitRootCommits.some((c) => current.gitRootCommits.includes(c)) ? 'match' : 'differ';
  }
  const names = new Set([...Object.keys(previous.buckets || {}), ...Object.keys(current.buckets || {})]);
  let same = 0;
  const changed = [];
  const added = [];
  const removed = [];
  for (const n of names) {
    const a = (previous.buckets || {})[n];
    const b = (current.buckets || {})[n];
    if (a && b) { if (a.digest === b.digest) same += 1; else changed.push(n); }
    else if (b) added.push(n);
    else removed.push(n);
  }
  const ratio = names.size ? same / names.size : 0;
  const identical = previous.contentDigest === current.contentDigest;
  let assessment;
  if (identical) assessment = 'identical-content';
  else if (git === 'differ') assessment = 'likely-different';
  else if (git === 'match' || ratio >= 0.8) assessment = 'likely-same';
  else if (ratio >= 0.4) assessment = 'uncertain';
  else assessment = 'likely-different';
  return {
    assessment,
    advisory: true,
    gitRootCommits: git,
    pathsDigest: previous.pathsDigest === current.pathsDigest ? 'equal' : 'differ',
    contentDigest: identical ? 'equal' : 'differ',
    fileCount: { recorded: previous.fileCount, now: current.fileCount },
    buckets: { total: names.size, unchanged: same, changed, added, removed },
  };
}

// -------------------------------------------------------------------------------------------------
// The identity record
// -------------------------------------------------------------------------------------------------

function recordPath(dataRoot) {
  return path.join(dataRoot, RECORD_FILENAME);
}

/** The record, or null when none exists. Throws AutomationRootError(IDENTITY_INVALID) when it is unreadable. */
function readRecord(dataRoot, fsImpl = fs) {
  const file = recordPath(dataRoot);
  if (!fsImpl.existsSync(file)) return null;
  let rec;
  try {
    rec = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new AutomationRootError(`${toPosix(file)} is not valid JSON (${err.message}). Fix or restore it; the platform will not guess which automation project it describes.`, CODES.IDENTITY_INVALID);
  }
  if (!rec || rec.schemaVersion !== RECORD_SCHEMA || typeof rec.rootId !== 'string' || !rec.rootId || typeof rec.lastKnownRealPath !== 'string') {
    throw new AutomationRootError(`${toPosix(file)} is not a valid automation root record (schemaVersion ${RECORD_SCHEMA} with rootId and lastKnownRealPath required).`, CODES.IDENTITY_INVALID);
  }
  return rec;
}

function writeRecord(dataRoot, record, fsImpl = fs) {
  const file = recordPath(dataRoot);
  fsImpl.mkdirSync(dataRoot, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fsImpl.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  fsImpl.renameSync(tmp, file);
}

function newRootId() {
  return `ar-${crypto.randomUUID()}`;
}

function locationFields(rootPath, fsImpl) {
  const abs = path.resolve(rootPath);
  return {
    lastKnownPath: toPosix(abs),
    lastKnownRealPath: toPosix(canonicalPath(abs, fsImpl)),
    platform: process.platform,
  };
}

/**
 * Evaluate the configured path against the record. Cheap (reads one small file; no directory scan), so
 * resolveRoots() can call it. Never throws — an unreadable record is reported as `identity-invalid`.
 *
 * status: unrecorded | verified | relocation-pending | missing | identity-invalid
 */
function evaluateIdentity({ rootPath, dataRoot, fs: fsImpl = fs }) {
  const exists = fsImpl.existsSync(rootPath);
  let record;
  try {
    record = readRecord(dataRoot, fsImpl);
  } catch (err) {
    return { status: 'identity-invalid', exists, rootId: null, recordedPath: null, detail: err.message };
  }
  if (!record) return { status: exists ? 'unrecorded' : 'missing', exists, rootId: null, recordedPath: null, detail: null };

  const here = fold(toPosix(canonicalPath(rootPath, fsImpl)));
  if (here !== fold(record.lastKnownRealPath)) {
    return {
      status: 'relocation-pending', exists, rootId: record.rootId, recordedPath: record.lastKnownPath || record.lastKnownRealPath,
      detail: `configured path resolves to ${toPosix(canonicalPath(rootPath, fsImpl))}, but the recorded location of ${record.rootId} is ${record.lastKnownRealPath}`,
    };
  }
  return { status: exists ? 'verified' : 'missing', exists, rootId: record.rootId, recordedPath: record.lastKnownPath || record.lastKnownRealPath, detail: null };
}

/** First recording of an identity for a root that has none. Refuses to overwrite an existing record. */
function createIdentity({ dataRoot, rootPath, configuredAs, now, fs: fsImpl = fs, evidence, reason }) {
  if (fsImpl.existsSync(recordPath(dataRoot))) {
    throw new AutomationRootError(`${toPosix(recordPath(dataRoot))} already exists — use relocation/replacement, which keep the history.`, CODES.IDENTITY_INVALID);
  }
  const stamp = now.toISOString();
  const record = {
    schemaVersion: RECORD_SCHEMA,
    rootId: newRootId(),
    configuredAs: configuredAs || null,
    ...locationFields(rootPath, fsImpl),
    evidence: evidence || computeEvidence(rootPath, { fs: fsImpl }),
    createdAt: stamp,
    confirmedAt: stamp,
    history: [{ at: stamp, event: 'recorded', to: locationFields(rootPath, fsImpl), reason: reason || 'initial recording' }],
  };
  writeRecord(dataRoot, record, fsImpl);
  return record;
}

/**
 * Confirmed change of location.
 *   relocation — the SAME project moved: keeps `rootId`.
 *   replace    — a DIFFERENT project: a new `rootId`; the old identity stays in `history`/`previousRoots`.
 */
function rebindIdentity({ dataRoot, rootPath, configuredAs, mode, now, fs: fsImpl = fs, evidence, reason }) {
  if (mode !== 'relocation' && mode !== 'replace') {
    throw new AutomationRootError('rebindIdentity mode must be "relocation" or "replace".', CODES.INVALID_CANDIDATE);
  }
  const previous = readRecord(dataRoot, fsImpl);
  if (!previous) throw new AutomationRootError('No identity is recorded yet — record one first.', CODES.IDENTITY_INVALID);
  const stamp = now.toISOString();
  const current = evidence || computeEvidence(rootPath, { fs: fsImpl });
  const comparison = compareEvidence(previous.evidence, current);
  const to = locationFields(rootPath, fsImpl);
  const next = {
    ...previous,
    configuredAs: configuredAs || null,
    ...to,
    evidence: current,
    confirmedAt: stamp,
  };
  const entry = {
    at: stamp,
    event: mode === 'relocation' ? 'relocated' : 'replaced',
    from: { lastKnownPath: previous.lastKnownPath, lastKnownRealPath: previous.lastKnownRealPath, platform: previous.platform },
    to,
    evidenceAssessment: comparison.assessment,
    reason: reason || null,
  };
  if (mode === 'replace') {
    next.rootId = newRootId();
    next.previousRoots = (previous.previousRoots || []).concat({
      rootId: previous.rootId,
      lastKnownPath: previous.lastKnownPath,
      lastKnownRealPath: previous.lastKnownRealPath,
      replacedAt: stamp,
    });
    entry.previousRootId = previous.rootId;
    entry.rootId = next.rootId;
  }
  next.history = (previous.history || []).concat(entry);
  writeRecord(dataRoot, next, fsImpl);
  return { record: next, comparison };
}

// -------------------------------------------------------------------------------------------------
// The gate
// -------------------------------------------------------------------------------------------------

/**
 * Throws unless `automation` (the `roots.automation` block) is safe to use for an automation operation.
 * Returns `{ root, status, rootId, source }`. `unrecorded` is allowed (a project configured before identity
 * recording existed keeps working — identity is recorded only by an explicit command, never silently) and is
 * reported so callers/doctor can say so.
 */
function assertAutomationRootUsable(automation, root, opts = {}) {
  // intent: 'write' (generation, repair, target writes — the default, fail closed) or 'read' (resolving where the
  // suite is, executing it). Only `unrecorded` distinguishes them.
  const intent = opts.intent === 'read' ? 'read' : 'write';
  if (automation && automation.status === 'invalid') {
    throw new AutomationRootError(
      `The configured Automation Root is invalid, so this automation operation cannot run. ${automation.detail || ''} ` +
        'Other stages are unaffected. Fix it with `agentic-testing automation-root set --path <existing project>` ' +
        '(or `--new <folder>`), or edit automation.projectRoot in platform.config.json.',
      CODES.INVALID_CANDIDATE,
    );
  }
  if (!automation || !automation.configured || !root) {
    throw new AutomationRootError(
      'No Automation Root is configured, so this automation operation cannot run. Other stages are unaffected. ' +
        'Configure one with `agentic-testing automation-root set --path <existing project>` ' +
        '(or `--new <folder>` to create one), or set `automation.projectRoot` in platform.config.json.',
      CODES.NOT_CONFIGURED,
    );
  }
  const result = (status) => ({ root, status, rootId: automation.rootId || null, source: automation.source, model: automation.model || null });
  switch (automation.status) {
    case 'relocation-pending':
      throw new AutomationRootError(
        `The Automation Root path changed and has not been confirmed. ${automation.detail || ''}\n` +
          'Refusing to treat a different location as the original project. Review it with ' +
          '`agentic-testing automation-root status`, then confirm with ' +
          (automation.model === 'shared'
            ? '`agentic-testing automation-root relocate --path <p>` (the same project, moved on this machine) or `... switch` (a different project).'
            : '`agentic-testing automation-root confirm` (same project moved) or `... set --path <p> --replace` (a different project).'),
        CODES.RELOCATION_UNCONFIRMED,
      );
    case 'unadopted': {
      if (automation.ephemeralRequested && typeof opts.verifyEphemeral === 'function') {
        // CI / ephemeral: the expected id matched the shared id; the resolved project's evidence must now agree.
        const a = opts.verifyEphemeral();
        if (a.contradictions && a.contradictions.length) {
          throw new AutomationRootError(
            `The resolved project contradicts the shared identity ${automation.rootId}: ${a.contradictions.map((c) => `${c.signal} (recorded ${c.recorded}, now ${c.now})`).join('; ')}. ` +
              'AGENTIC_TESTING_AUTOMATION_ROOT_ID is an expected value, not proof — review with `automation-root validate`.',
            CODES.IDENTITY_MISMATCH,
          );
        }
        if (a.quality === 'strong' || a.quality === 'moderate') return { ...result('verified-ephemeral'), assessment: a.quality };
        throw new AutomationRootError(
          `Ephemeral verification of ${automation.rootId} refused: the evidence for ${root} is only "${a.quality}". ` +
            'An environment variable alone is never proof of identity — adopt the identity explicitly (`automation-root adopt`).',
          CODES.NOT_ADOPTED,
        );
      }
      throw new AutomationRootError(
        `This machine has not adopted the shared Automation Root identity ${automation.rootId}. ${automation.detail || ''}\n` +
          'Other stages are unaffected. Review and adopt it explicitly with `agentic-testing automation-root adopt` ' +
          '(CI: set AGENTIC_TESTING_AUTOMATION_ROOT_ID to the expected id for an ephemeral, evidence-checked verification).',
        CODES.NOT_ADOPTED,
      );
    }
    case 'identity-changed':
      throw new AutomationRootError(
        `The shared Automation Root identity changed. ${automation.detail || ''}\n` +
          'Refusing to keep using the previously adopted project. Review the change, then adopt the new identity with `agentic-testing automation-root adopt`.',
        CODES.IDENTITY_CHANGED,
      );
    case 'identity-mismatch':
      throw new AutomationRootError(`Automation Root identity mismatch. ${automation.detail || ''}`, CODES.IDENTITY_MISMATCH);
    case 'unrecorded':
      if (intent === 'read') return result('unrecorded');
      throw new AutomationRootError(
        `No identity is established for the Automation Root ${root}, so automation code cannot be generated or modified there. ` +
          'Reading and executing still work. Establish it with `agentic-testing automation-root establish` (writes only to the data root).',
        CODES.IDENTITY_NOT_ESTABLISHED,
      );
    case 'missing':
      throw new AutomationRootError(
        `The Automation Root does not exist: ${root}. The platform will not create a new project at a configured path ` +
          'by itself — create/restore it, or choose another with `agentic-testing automation-root set`.',
        CODES.MISSING,
      );
    case 'identity-invalid':
      throw new AutomationRootError(`The automation root identity record is unusable. ${automation.detail || ''}`, CODES.IDENTITY_INVALID);
    case 'verified':
      return result('verified');
    default:
      throw new AutomationRootError(`Unknown Automation Root status "${automation.status}" — refusing (fail closed).`, CODES.IDENTITY_INVALID);
  }
}

module.exports = {
  AutomationRootError,
  CODES,
  RECORD_FILENAME,
  RECORD_SCHEMA,
  canonicalPath,
  inspectCandidate,
  computeEvidence,
  compareEvidence,
  recordPath,
  readRecord,
  writeRecord,
  evaluateIdentity,
  createIdentity,
  rebindIdentity,
  assertAutomationRootUsable,
  CODE_ROOT,
  _internals: { fold, related, relIn, toPosix, EVIDENCE_SKIP_DIRS, gitRootCommits },
};
