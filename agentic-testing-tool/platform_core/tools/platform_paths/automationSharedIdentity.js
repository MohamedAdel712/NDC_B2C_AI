// Automation Root identity, multi-developer model (schema 2) — SHARED project identity + MACHINE-LOCAL state.
//
//   <dataRoot>/automation_identity.json             SHARED, Git-tracked. WHICH project: a stable
//                                                    `automationRootId`, the relative configured path, path-free
//                                                    evidence, retired identities. Never an absolute path.
//   <dataRoot>/.local/automation_root.local.json     MACHINE-LOCAL, Git-ignored (a nested `.gitignore` of `*` is
//                                                    written beside it). WHERE this checkout last verified the
//                                                    project, an optional per-developer path, local history.
//
// Which model applies is decided by which files exist, never by a setting:
//   shared file present            -> 'shared' model (this module)
//   only legacy automation_root.json -> 'legacy' model (automationIdentity.js, behaviour unchanged)
//   neither                        -> 'none' (unrecorded: reads allowed, writes refused until established)
// The shared model takes over ONLY after an explicit `establish`, `adopt-legacy` or `init`. Nothing here migrates,
// rewrites, moves or deletes the legacy record.
//
// Local state is bound to the real path of the DATA ROOT (not the code location), so a copied `.local` folder in
// another clone is ignored, and a plugin/code update never invalidates an adoption.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const identity = require('./automationIdentity');

const { AutomationRootError, CODES } = identity;
const { fold, toPosix } = identity._internals;

const SHARED_FILENAME = 'automation_identity.json';
const LOCAL_DIRNAME = '.local';
const LOCAL_FILENAME = 'automation_root.local.json';
const SCHEMA = 2;

const sharedPath = (dataRoot) => path.join(dataRoot, SHARED_FILENAME);
const localDir = (dataRoot) => path.join(dataRoot, LOCAL_DIRNAME);
const localPath = (dataRoot) => path.join(localDir(dataRoot), LOCAL_FILENAME);
const realPosix = (p, fsImpl) => toPosix(identity.canonicalPath(path.resolve(p), fsImpl));
const newRootId = () => `ar-${crypto.randomUUID()}`;
const sha256File = (file, fsImpl = fs) => crypto.createHash('sha256').update(fsImpl.readFileSync(file)).digest('hex');

/** A string that is an absolute filesystem path on any platform. */
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|\/(?!\/))/;
function absolutePathsIn(value, at = '') {
  if (typeof value === 'string') return ABSOLUTE.test(value) ? [`${at || '(root)'} = ${value}`] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => absolutePathsIn(v, `${at}[${i}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => absolutePathsIn(v, at ? `${at}.${k}` : k));
  return [];
}

function writeJsonAtomic(file, value, fsImpl = fs) {
  fsImpl.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fsImpl.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fsImpl.renameSync(tmp, file);
}

function readJson(file, fsImpl, what) {
  if (!fsImpl.existsSync(file)) return null;
  try {
    return JSON.parse(fsImpl.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new AutomationRootError(`${toPosix(file)} is not valid JSON (${err.message}). Fix or restore the ${what}; the platform will not guess which automation project it describes.`, CODES.IDENTITY_INVALID);
  }
}

// -------------------------------------------------------------------------------------------------
// Shared identity
// -------------------------------------------------------------------------------------------------

function readShared(dataRoot, fsImpl = fs) {
  const file = sharedPath(dataRoot);
  const rec = readJson(file, fsImpl, 'shared identity');
  if (rec === null) return null;
  if (!rec || rec.schemaVersion !== SCHEMA || typeof rec.automationRootId !== 'string' || !/^ar-/.test(rec.automationRootId)) {
    throw new AutomationRootError(`${toPosix(file)} is not a valid shared automation identity (schemaVersion ${SCHEMA} with automationRootId required; this platform version does not read schemaVersion ${rec && rec.schemaVersion}).`, CODES.IDENTITY_INVALID);
  }
  const abs = absolutePathsIn(rec);
  if (abs.length) {
    throw new AutomationRootError(`${toPosix(file)} contains machine-specific absolute paths (${abs.join('; ')}). The shared identity is Git-tracked and must be path-free.`, CODES.IDENTITY_INVALID);
  }
  return rec;
}

function writeShared(dataRoot, rec, fsImpl = fs) {
  const abs = absolutePathsIn(rec);
  if (abs.length) throw new AutomationRootError(`Refusing to write absolute paths into the Git-tracked shared identity: ${abs.join('; ')}`, CODES.IDENTITY_INVALID);
  writeJsonAtomic(sharedPath(dataRoot), rec, fsImpl);
}

// -------------------------------------------------------------------------------------------------
// Machine-local state
// -------------------------------------------------------------------------------------------------

function readLocal(dataRoot, fsImpl = fs) {
  const file = localPath(dataRoot);
  const rec = readJson(file, fsImpl, 'machine-local automation state');
  if (rec === null) return null;
  if (!rec || rec.schemaVersion !== SCHEMA || typeof rec.automationRootId !== 'string' || typeof rec.lastVerifiedRealPath !== 'string') {
    throw new AutomationRootError(`${toPosix(file)} is not valid machine-local automation state (schemaVersion ${SCHEMA}).`, CODES.IDENTITY_INVALID);
  }
  return rec;
}

/** Local state applies only to the checkout whose data root it was written for. */
function localBoundHere(local, dataRoot, fsImpl = fs) {
  return Boolean(local) && fold(local.dataRootRealPath || '') === fold(realPosix(dataRoot, fsImpl));
}

function writeLocal(dataRoot, rec, fsImpl = fs) {
  const dir = localDir(dataRoot);
  fsImpl.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!fsImpl.existsSync(ignore)) fsImpl.writeFileSync(ignore, '# Machine-local Automation Root state - never committed.\n*\n', 'utf8');
  writeJsonAtomic(localPath(dataRoot), rec, fsImpl);
}

function localLocation(rootPath, fsImpl) {
  const abs = path.resolve(rootPath);
  return { lastVerifiedPath: toPosix(abs), lastVerifiedRealPath: realPosix(abs, fsImpl), platform: process.platform };
}

const summarizeAssessment = (a) => (a ? {
  quality: a.quality,
  contradictions: (a.contradictions || []).map((c) => c.signal),
  acceptedWeak: Boolean(a.acceptedWeak),
  acceptedContradictions: a.acceptedContradictions || [],
} : null);

/** Relative configured path for the shared file; an absolute one (e.g. another drive) is kept out of it. */
const sharedConfiguredAs = (configuredAs) => (typeof configuredAs === 'string' && !ABSOLUTE.test(configuredAs) ? configuredAs : null);

// -------------------------------------------------------------------------------------------------
// Operations (each writes exactly what its name says; callers plan + confirm first)
// -------------------------------------------------------------------------------------------------

/** First identity for a project that has none (no shared and no legacy record). Writes shared + local. */
function establish({ dataRoot, rootPath, configuredAs, evidence, now, by = null, fs: fsImpl = fs }) {
  if (fsImpl.existsSync(sharedPath(dataRoot))) throw new AutomationRootError(`${toPosix(sharedPath(dataRoot))} already exists — adopt it, or use switch for a different project.`, CODES.IDENTITY_INVALID);
  if (fsImpl.existsSync(identity.recordPath(dataRoot))) throw new AutomationRootError(`A legacy ${identity.RECORD_FILENAME} exists — use adopt-legacy so its identity is preserved.`, CODES.IDENTITY_INVALID);
  const stamp = now.toISOString();
  const shared = {
    schemaVersion: SCHEMA,
    automationRootId: newRootId(),
    configuredAs: sharedConfiguredAs(configuredAs),
    establishedAt: stamp,
    establishedBy: by,
    origin: { kind: 'established' },
    evidence,
    evidenceHistory: [],
    previousIdentities: [],
  };
  writeShared(dataRoot, shared, fsImpl);
  const local = {
    schemaVersion: SCHEMA,
    automationRootId: shared.automationRootId,
    dataRootRealPath: realPosix(dataRoot, fsImpl),
    localProjectRoot: null,
    ...localLocation(rootPath, fsImpl),
    adoptedAt: stamp,
    adoptedBy: by,
    confirmedAt: stamp,
    assessmentAtAdoption: { quality: 'established', contradictions: [], acceptedWeak: false, acceptedContradictions: [] },
    history: [{ at: stamp, event: 'established', to: toPosix(path.resolve(rootPath)), reason: 'identity established on this machine' }],
  };
  writeLocal(dataRoot, local, fsImpl);
  return { shared, local };
}

/** First-time (or re-)adoption of the shared identity on this machine. Writes local only. */
function adopt({ dataRoot, rootPath, now, by = null, assessment, localProjectRoot = null, fs: fsImpl = fs }) {
  const shared = readShared(dataRoot, fsImpl);
  if (!shared) throw new AutomationRootError('No shared identity to adopt.', CODES.IDENTITY_INVALID);
  let previous = null;
  try { previous = readLocal(dataRoot, fsImpl); } catch { previous = null; }
  const bound = localBoundHere(previous, dataRoot, fsImpl);
  const stamp = now.toISOString();
  const event = bound && previous.automationRootId !== shared.automationRootId ? 're-adopted' : 'adopted';
  const local = {
    schemaVersion: SCHEMA,
    automationRootId: shared.automationRootId,
    dataRootRealPath: realPosix(dataRoot, fsImpl),
    localProjectRoot: localProjectRoot ? toPosix(path.resolve(localProjectRoot)) : null,
    ...localLocation(rootPath, fsImpl),
    adoptedAt: stamp,
    adoptedBy: by,
    confirmedAt: stamp,
    assessmentAtAdoption: summarizeAssessment(assessment),
    history: (bound ? previous.history || [] : []).concat({
      at: stamp, event, from: bound ? previous.lastVerifiedRealPath : null, to: toPosix(path.resolve(rootPath)),
      previousAutomationRootId: bound && previous.automationRootId !== shared.automationRootId ? previous.automationRootId : undefined,
      reason: event === 're-adopted' ? 'the shared identity changed' : 'first adoption on this machine',
    }),
  };
  writeLocal(dataRoot, local, fsImpl);
  return local;
}

/** The SAME project at a new location on THIS machine. Local only; the shared identity is never touched. */
function relocate({ dataRoot, rootPath, now, assessment, localProjectRoot, event = 'relocated', reason = null, fs: fsImpl = fs }) {
  const shared = readShared(dataRoot, fsImpl);
  const previous = readLocal(dataRoot, fsImpl);
  if (!shared || !previous || !localBoundHere(previous, dataRoot, fsImpl) || previous.automationRootId !== shared.automationRootId) {
    throw new AutomationRootError('This machine has not adopted the shared identity — run `automation-root adopt` first.', CODES.NOT_ADOPTED);
  }
  const stamp = now.toISOString();
  const next = {
    ...previous,
    ...localLocation(rootPath, fsImpl),
    localProjectRoot: localProjectRoot === undefined ? previous.localProjectRoot : (localProjectRoot ? toPosix(path.resolve(localProjectRoot)) : null),
    confirmedAt: stamp,
    history: (previous.history || []).concat({
      at: stamp, event, from: previous.lastVerifiedRealPath, to: toPosix(path.resolve(rootPath)),
      evidence: summarizeAssessment(assessment), reason,
    }),
  };
  writeLocal(dataRoot, next, fsImpl);
  return next;
}

/** A DIFFERENT automation project: new id; the old one is retired into previousIdentities. Shared + local. */
function switchIdentity({ dataRoot, rootPath, configuredAs, evidence, now, approvedBy, reason, fs: fsImpl = fs }) {
  const previous = readShared(dataRoot, fsImpl);
  if (!previous) throw new AutomationRootError('No shared identity exists — use establish.', CODES.IDENTITY_INVALID);
  const stamp = now.toISOString();
  const shared = {
    ...previous,
    automationRootId: newRootId(),
    configuredAs: sharedConfiguredAs(configuredAs),
    establishedAt: stamp,
    establishedBy: approvedBy,
    origin: { kind: 'switched', from: previous.automationRootId },
    evidence,
    evidenceHistory: [],
    previousIdentities: (previous.previousIdentities || []).concat({
      automationRootId: previous.automationRootId,
      configuredAs: previous.configuredAs,
      retiredAt: stamp,
      retiredBy: approvedBy,
      reason,
      evidence: previous.evidence,
      evidenceHistory: previous.evidenceHistory || [],
    }),
  };
  writeShared(dataRoot, shared, fsImpl);
  const local = adopt({ dataRoot, rootPath, now, by: approvedBy, assessment: { quality: 'switched', contradictions: [] }, fs: fsImpl });
  return { shared, local };
}

/** Records reviewed new evidence for the SAME identity (remote migration, rename, restructuring). Shared only. */
function refreshEvidence({ dataRoot, evidence, now, approvedBy, reason, acceptedContradictions = [], fs: fsImpl = fs }) {
  const previous = readShared(dataRoot, fsImpl);
  if (!previous) throw new AutomationRootError('No shared identity exists.', CODES.IDENTITY_INVALID);
  const stamp = now.toISOString();
  const shared = {
    ...previous,
    evidence,
    evidenceHistory: (previous.evidenceHistory || []).concat({
      at: stamp,
      approvedBy,
      reason,
      acceptedContradictions,
      previous: {
        computedAt: previous.evidence && previous.evidence.computedAt,
        buildManifest: previous.evidence && previous.evidence.buildManifest,
        remotes: previous.evidence && previous.evidence.remotes,
        repoRootCommits: previous.evidence && previous.evidence.repoRootCommits,
        contentDigest: previous.evidence && previous.evidence.contentDigest,
      },
    }),
  };
  writeShared(dataRoot, shared, fsImpl);
  return shared;
}

/**
 * Opt-in conversion of a legacy (schema 1) record: KEEPS its rootId; the legacy file is read, never changed.
 * Shared gets only path-free data; the legacy paths and history go to the machine-local state.
 */
function adoptLegacy({ dataRoot, rootPath, configuredAs, evidence, now, by, fs: fsImpl = fs }) {
  if (fsImpl.existsSync(sharedPath(dataRoot))) throw new AutomationRootError(`${toPosix(sharedPath(dataRoot))} already exists — nothing to adopt.`, CODES.IDENTITY_INVALID);
  const legacyFile = identity.recordPath(dataRoot);
  const legacy = identity.readRecord(dataRoot, fsImpl);
  if (!legacy) throw new AutomationRootError(`No legacy ${identity.RECORD_FILENAME} to adopt.`, CODES.IDENTITY_INVALID);
  const legacySha = sha256File(legacyFile, fsImpl);
  const stamp = now.toISOString();
  const shared = {
    schemaVersion: SCHEMA,
    automationRootId: legacy.rootId,
    configuredAs: sharedConfiguredAs(configuredAs || legacy.configuredAs),
    establishedAt: legacy.createdAt || stamp,
    establishedBy: by,
    origin: {
      kind: 'legacy-adopted',
      adoptedAt: stamp,
      legacySchemaVersion: legacy.schemaVersion,
      legacyRecordSha256: legacySha,
      legacyEvidence: legacy.evidence ? {
        algorithm: legacy.evidence.algorithm,
        fileCount: legacy.evidence.fileCount,
        pathsDigest: legacy.evidence.pathsDigest,
        contentDigest: legacy.evidence.contentDigest,
        repoRootCommits: legacy.evidence.gitRootCommits || [],
      } : null,
    },
    evidence,
    evidenceHistory: [],
    previousIdentities: (legacy.previousRoots || []).map((p) => ({ automationRootId: p.rootId, retiredAt: p.replacedAt, retiredBy: null, reason: 'replaced (legacy record)' })),
  };
  writeShared(dataRoot, shared, fsImpl);
  const local = {
    schemaVersion: SCHEMA,
    automationRootId: legacy.rootId,
    dataRootRealPath: realPosix(dataRoot, fsImpl),
    localProjectRoot: null,
    ...localLocation(rootPath, fsImpl),
    adoptedAt: stamp,
    adoptedBy: by,
    confirmedAt: stamp,
    assessmentAtAdoption: { quality: 'legacy-adopted', contradictions: [], acceptedWeak: false, acceptedContradictions: [] },
    history: [{ at: stamp, event: 'legacy-imported', legacyRecordSha256: legacySha, legacyHistory: legacy.history || [], to: toPosix(path.resolve(rootPath)) }],
  };
  writeLocal(dataRoot, local, fsImpl);
  return { shared, local, legacyRecordSha256: legacySha };
}

// -------------------------------------------------------------------------------------------------
// Evaluation (cheap: two small files, no directory scan) — used by resolveRoots()
// -------------------------------------------------------------------------------------------------

/**
 * Which identity model applies, and the machine-local path override if one is adopted here.
 * Never throws: an unreadable file is reported as { model: 'shared', error }.
 */
function loadModel(dataRoot, fsImpl = fs) {
  const hasShared = fsImpl.existsSync(sharedPath(dataRoot));
  const hasLegacy = fsImpl.existsSync(identity.recordPath(dataRoot));
  if (!hasShared) return { model: hasLegacy ? 'legacy' : 'none', shared: null, local: null, legacyPresent: hasLegacy };
  let shared = null;
  let local = null;
  try { shared = readShared(dataRoot, fsImpl); } catch (err) { return { model: 'shared', error: err.message, legacyPresent: hasLegacy }; }
  try { local = readLocal(dataRoot, fsImpl); } catch (err) { return { model: 'shared', shared, error: err.message, legacyPresent: hasLegacy }; }
  const bound = localBoundHere(local, dataRoot, fsImpl);
  return { model: 'shared', shared, local: bound ? local : null, foreignLocal: local && !bound ? local : null, legacyPresent: hasLegacy };
}

/**
 * status (shared model): verified | unadopted | relocation-pending | identity-changed | identity-mismatch | missing
 *                         | identity-invalid
 * `expectedId` is AGENTIC_TESTING_AUTOMATION_ROOT_ID (an expected value, never proof).
 */
function evaluateShared({ rootPath, loaded, expectedId, fs: fsImpl = fs }) {
  const exists = fsImpl.existsSync(rootPath);
  const base = { model: 'shared', exists, legacySuperseded: Boolean(loaded.legacyPresent) };
  if (loaded.error) return { ...base, status: 'identity-invalid', rootId: null, recordedPath: null, detail: loaded.error };
  const { shared, local } = loaded;
  const id = shared.automationRootId;
  if (expectedId && expectedId !== id) {
    return { ...base, status: 'identity-mismatch', rootId: id, recordedPath: null, detail: `AGENTIC_TESTING_AUTOMATION_ROOT_ID is ${expectedId}, but the shared identity is ${id}` };
  }
  if (!local) {
    const detail = loaded.foreignLocal
      ? `machine-local state exists but belongs to another checkout (${loaded.foreignLocal.dataRootRealPath}); it is ignored here`
      : `shared identity ${id} has not been adopted on this machine`;
    return { ...base, status: 'unadopted', rootId: id, recordedPath: null, detail, ephemeralRequested: Boolean(expectedId) };
  }
  if (local.automationRootId !== id) {
    return { ...base, status: 'identity-changed', rootId: id, recordedPath: local.lastVerifiedPath, detail: `this machine adopted ${local.automationRootId}, but the shared identity is now ${id} (a different automation project was switched to)` };
  }
  if (!exists) return { ...base, status: 'missing', rootId: id, recordedPath: local.lastVerifiedPath, detail: null };
  const here = realPosix(rootPath, fsImpl);
  if (fold(here) !== fold(local.lastVerifiedRealPath)) {
    return { ...base, status: 'relocation-pending', rootId: id, recordedPath: local.lastVerifiedPath, detail: `the path resolves to ${here}, but this machine last verified ${id} at ${local.lastVerifiedRealPath}` };
  }
  return { ...base, status: 'verified', rootId: id, recordedPath: local.lastVerifiedPath, detail: null };
}

module.exports = {
  SCHEMA,
  SHARED_FILENAME,
  LOCAL_DIRNAME,
  LOCAL_FILENAME,
  sharedPath,
  localPath,
  localDir,
  readShared,
  readLocal,
  localBoundHere,
  absolutePathsIn,
  sharedConfiguredAs,
  establish,
  adopt,
  relocate,
  switchIdentity,
  refreshEvidence,
  adoptLegacy,
  loadModel,
  evaluateShared,
  sha256File,
};
