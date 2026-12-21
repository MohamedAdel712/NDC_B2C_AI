'use strict';

// Automatic synchronization of approved Knowledge Sources as a platform lifecycle step.
//
// WHEN: once per run, when its Project Context begins — never before each query. The run records what it selected in
// `<run>/metadata/knowledge_sync.json` (runPin.js), and every later read that names the run uses exactly that snapshot.
//
// WHAT, for each registered source, in order, independently (one failure never stops the others):
//
//   status                  meaning                                                              snapshot usable
//   initialized             there was no cache; it was downloaded                                yes
//   updated                 the origin's revision changed; the new version was downloaded        yes
//   current                 checked; the origin's revision equals the cache; nothing downloaded  yes
//   stale-fallback          the check or download FAILED, and an older intact version built from
//                           the approved definition exists: it is used, marked potentially
//                           outdated                                                             yes (outdated)
//   unavailable             the check or download failed and no valid version exists             no
//   skipped-not-approved    registered but not approved: never synchronized                      no
//   skipped-approval-stale  the definition changed after approval: never synchronized            no
//   unsupported-type        the source type has no provider in this version                      no
//
// An unavailable source is never reported as current. Only approved sources are synchronized, through the same
// approval/fingerprint check as every other access; definitions and approvals are never touched, and the origin is only read.

const path = require('path');
const registry = require('./registry');
const cache = require('./cache');
const versions = require('./versions');
const retention = require('./retention');
const runPins = require('./runPin');
const { providerFor } = require('./providers');
const { KnowledgeSourceError, redactText } = require('./errors');
const { withFileLock } = require('../run_manager/atomicFile');

const LOCK = Object.freeze({ timeoutMs: 20 * 60 * 1000, staleMs: 30 * 60 * 1000 });
const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

/**
 * The full project roots, for the cache-location safety check. When this process is not working inside the same project
 * (a library call from a test or another tool), only the data root is known and the check is made against it alone.
 */
function rootsFor(dataRoot) {
  try {
    // eslint-disable-next-line global-require
    const { resolveRoots } = require('../platform_paths/paths');
    const r = resolveRoots({ startDir: process.cwd(), fresh: true });
    if (r && r.dataRoot && norm(r.dataRoot) === norm(dataRoot)) return { toolRoot: r.toolRoot, dataRoot: r.dataRoot, targetRoot: r.targetRoot };
  } catch { /* not inside a platform project */ }
  return { dataRoot };
}

function errorOf(err) {
  const code = err && typeof err.code === 'string' ? err.code : 'UNEXPECTED';
  const known = err instanceof KnowledgeSourceError || /^[A-Z_]+$/.test(code);
  return { code, message: known ? redactText(String(err.message)).split('\n')[0].slice(0, 300) : 'unexpected failure in the knowledge source tool' };
}

/** Registered sources, each described; one with an unreadable definition is reported, not fatal. */
function describeAll(dataRoot) {
  const reg = registry.readRegistry(dataRoot);
  return reg.sources.map((entry) => {
    try { return registry.describe(entry); } catch (err) { return { id: entry.id, type: entry.type, status: 'invalid-definition', fingerprint: null, error: errorOf(err) }; }
  });
}

/** Synchronizes (or checks) one registered source and classifies the outcome. Never throws. */
function syncOne(roots, d, { env, execFileSync, now, force = false } = {}) {
  // eslint-disable-next-line global-require
  const ks = require('./index');
  const base = { id: d.id, type: d.type, checkedAt: now.toISOString(), definitionSha256: d.fingerprint || null, commit: null, commitDate: null, previousCommit: null, versionId: null, usable: false, potentiallyOutdated: false, error: null, note: null };
  if (d.status === 'proposed') return { ...base, status: 'skipped-not-approved', note: 'Registered but not approved: never synchronized.' };
  if (d.status === 'approval-stale') return { ...base, status: 'skipped-approval-stale', note: 'The definition changed after it was approved: never synchronized.' };
  if (d.status !== 'approved') return { ...base, status: 'skipped-not-approved', error: d.error || null, note: 'The definition could not be read: never synchronized.' };
  try { providerFor(d.type); } catch (err) { return { ...base, status: 'unsupported-type', error: errorOf(err), note: 'No provider for this source type in this version.' }; }

  try {
    const r = ks.sync(roots, d.id, { env, execFileSync, now, force });
    const status = r.downloaded ? (r.previousCommit === null ? 'initialized' : r.previousCommit !== r.commit ? 'updated' : 'current') : 'current';
    return { ...base, status, usable: true, commit: r.commit, commitDate: r.commitDate, previousCommit: r.previousCommit, versionId: r.versionId, note: r.downloaded ? null : 'The origin has not changed; the existing cache was reused.' };
  } catch (err) {
    if (err && (err.code === 'APPROVAL_STALE' || err.code === 'SOURCE_NOT_APPROVED')) return { ...base, status: err.code === 'APPROVAL_STALE' ? 'skipped-approval-stale' : 'skipped-not-approved', error: errorOf(err), note: 'Approval changed while synchronizing: nothing was used.' };
    const error = errorOf(err);
    // A failed check never leaves the run without evidence that is still valid: an intact older version, built from the
    // definition approved now, may be used — and is always labelled potentially outdated.
    let fb = null;
    try { fb = ks.cacheStatus(roots, d.id, { env }); } catch { /* no usable cache */ }
    if (fb && fb.intact && fb.versionId) {
      return { ...base, status: 'stale-fallback', usable: true, potentiallyOutdated: true, commit: fb.manifest.commit, commitDate: fb.manifest.commitDate, versionId: fb.versionId, error, note: 'Synchronization failed. The last valid snapshot is used and may be out of date.' };
    }
    return { ...base, status: 'unavailable', error, note: 'Synchronization failed and no valid snapshot exists. Nothing from this source is available.' };
  }
}

/**
 * Synchronizes every registered source once and reports. Writes no run record (that is ensureRunSync). Used by the
 * diagnostic `sync-all` command and by the lifecycle.
 */
function syncAll(roots, { env, execFileSync, now = new Date(), force = false } = {}) {
  let described;
  try { described = describeAll(roots.dataRoot); } catch (err) { return { registryError: errorOf(err), sources: [] }; }
  const full = described.length && !roots.toolRoot ? rootsFor(roots.dataRoot) : roots;
  return { registryError: null, sources: described.map((d) => syncOne(full, d, { env, execFileSync, now, force })) };
}

const pinOf = (e) => ({ versionId: e.versionId, commit: e.commit, definitionSha256: e.definitionSha256, status: e.status });

/**
 * The once-per-run lifecycle step. Idempotent: a run that already has a record is not re-checked, except
 *   - a source recorded `unavailable` is attempted again (there is no snapshot to switch away from), and
 *   - `refresh: true` (an explicit, named reopen of Stage 1) re-checks every source and may select a newer snapshot.
 * A refresh never overwrites: the superseded pin moves to the source's `history`, and a refresh that FAILS keeps the pin
 * the run already had.
 * @returns {{recorded: boolean, created: boolean, sources: object[], changed: object[], reason?: string, error?: object}}
 */
function ensureRunSync(roots, run, { env, execFileSync, now = new Date(), trigger = 'start', refresh = false, by = null, reason = null } = {}) {
  const dataRoot = roots.dataRoot;
  let described;
  try { described = describeAll(dataRoot); } catch (err) { return { recorded: false, created: false, sources: [], changed: [], error: errorOf(err), reason: 'the source registry could not be read' }; }
  const runDir = runPins.runDir(dataRoot, run);
  if (!described.length && !runPins.readPinDoc(dataRoot, run)) return { recorded: false, created: false, sources: [], changed: [], reason: 'no knowledge sources are registered' };
  const full = roots.toolRoot ? roots : rootsFor(dataRoot);

  return withFileLock(path.join(runDir, 'metadata', '.knowledge_sync.lock'), () => {
    let doc = runPins.readPinDoc(dataRoot, run);
    const created = !doc;
    if (!doc) doc = { schema: runPins.SCHEMA, run, createdAt: now.toISOString(), updatedAt: now.toISOString(), sources: {}, events: [] };

    const targets = described.filter((d) => created || refresh || (doc.sources[d.id] && doc.sources[d.id].status === 'unavailable'));
    // Nothing to do (a resume or retry, every source already decided): the record is left exactly as it is — not rewritten, no event added.
    if (!created && !targets.length) return { recorded: true, created: false, sources: [], changed: [], retention: [] };
    const outcomes = [];
    const changed = [];
    for (const d of targets) {
      let o = syncOne(full, d, { env, execFileSync, now });
      const prev = doc.sources[d.id];
      const prevHadPin = Boolean(prev && prev.versionId && runPins.USABLE.includes(prev.status));
      if (refresh && prevHadPin && (!o.usable || o.potentiallyOutdated)) {
        // A refresh that could not reach the origin must not take the run's existing snapshot away, and must not move it
        // either (the "last valid snapshot" the engine would fall back to may not be the one this run pinned).
        doc.sources[d.id] = { ...prev, refreshError: { at: now.toISOString(), status: o.status, error: o.error } };
        outcomes.push({ ...prev, refreshFailed: true, refreshStatus: o.status, error: o.error });
        continue;
      }
      let history = prev && Array.isArray(prev.history) ? prev.history.slice() : [];
      if (prevHadPin && (prev.versionId !== o.versionId || prev.commit !== o.commit)) {
        history.push({ ...pinOf(prev), supersededAt: now.toISOString(), trigger, by, reason });
        changed.push({ id: d.id, from: { commit: prev.commit, versionId: prev.versionId }, to: { commit: o.commit, versionId: o.versionId, status: o.status } });
      }
      o = { ...o, history };
      doc.sources[d.id] = o;
      outcomes.push(o);
    }
    doc.updatedAt = now.toISOString();
    doc.events.push({ at: now.toISOString(), trigger, refresh, by, reason, sources: outcomes.map((o) => ({ id: o.id, status: o.refreshFailed ? `refresh-failed (${o.refreshStatus})` : o.status, commit: o.commit })) });
    runPins.writePinDoc(dataRoot, run, doc);

    // Conservative retention, after the record is written so the new pin is already protected. Never fails the step.
    const retained = [];
    for (const o of outcomes) {
      try {
        const base = cache.resolveCacheBase({ env, roots: full });
        const p = retention.prune({ base, sourceDir: cache.sourceDirOf(base, dataRoot, o.id), dataRoot, sourceId: o.id });
        retained.push({ id: o.id, removed: p.removed, kept: p.retained.length, note: p.note });
      } catch { /* retention is best effort and never blocks */ }
    }
    return { recorded: true, created, sources: outcomes, changed, retention: retained };
  }, LOCK);
}

/**
 * What a read that names a run should do first. `pinned` runs read their pin. A `new` run (Stage 1 not started, so the
 * lifecycle has not run — a skill that skipped `state start`) has its record created now, before the first answer. A
 * `legacy` run (started before this existed, or outside the run state model) keeps its old, unpinned behaviour.
 * @returns {{pinned: boolean, mode: string, sync?: object}}
 */
function prepareRun(roots, run, opts = {}) {
  const mode = runPins.runMode(roots.dataRoot, run);
  if (mode === 'legacy') return { pinned: false, mode };
  if (mode === 'new') {
    const sync = ensureRunSync(roots, run, { ...opts, trigger: 'first-query' });
    return { pinned: sync.recorded || Boolean(runPins.readPinDoc(roots.dataRoot, run)), mode, sync };
  }
  return { pinned: true, mode };
}

module.exports = { rootsFor, syncAll, ensureRunSync, prepareRun, syncOne, describeAll };
