'use strict';

// Versioned cache: every synchronized state of a source is kept as its own complete, never-edited folder.
//
//   <cache>/<project>/<source>/
//       versions/<commit>__<fingerprint12>/   docs/ meta/ index.json manifest.json — one complete version
//       current.json                          the version unpinned readers use; replaced atomically, last
//       snapshots/  .sync.lock                per source, shared by every version
//       docs/ meta/ index.json manifest.json  a cache written before versions existed — the "legacy" version, read in
//                                             place, never moved, never deleted, never rewritten by this module
//
// Promotion writes the new version completely, then replaces current.json in one atomic rename. A failure at any step leaves
// current.json — and so every reader — exactly where it was. A run that pinned a version keeps reading that version
// whatever current.json says; if the version is gone, the read fails (SNAPSHOT_PIN_UNAVAILABLE) rather than switching.

const fs = require('fs');
const path = require('path');
const cache = require('./cache');
const { writeJsonAtomic, sleepSync } = require('../run_manager/atomicFile');
const { KnowledgeSourceError } = require('./errors');

const CURRENT_SCHEMA = cache.CURRENT_SCHEMA;
const VERSION_ID_RE = cache.VERSION_ID_RE;
const LEGACY = 'legacy';
const TRANSIENT = new Set(['EPERM', 'EACCES', 'EBUSY']);

// Test seam: lets a test make a promotion fail at a named step. Nothing sets these outside tests.
const hooks = {};

const versionsDir = (sourceDir) => path.join(sourceDir, 'versions');
const currentFile = (sourceDir) => path.join(sourceDir, 'current.json');
const versionIdOf = (commit, fingerprint) => `${commit}__${String(fingerprint).slice(0, 12)}`;
const commitOfVersionId = (id) => String(id).split('__')[0];

const isRealDir = (p, sourceDir) => {
  try {
    const st = fs.lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink() && cache.within(sourceDir, p);
  } catch { return false; }
};

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

/** The pointer file, or null when it is absent or not a valid pointer. */
function readCurrent(sourceDir) {
  const cur = readJson(currentFile(sourceDir));
  if (!cur || cur.schema !== CURRENT_SCHEMA || !VERSION_ID_RE.test(String(cur.versionId))) return null;
  return cur;
}

/** The manifest of a cache written before versions existed (at the source folder's root), or null. */
const legacyManifest = (sourceDir) => readJson(path.join(sourceDir, 'manifest.json'));

const unavailable = (label, pin, why) => new KnowledgeSourceError(
  `The snapshot this run pinned for "${label}" (${String(pin.commit || '').slice(0, 12) || 'unknown commit'}) is not available: ${why}. A run never switches to another snapshot silently; reopen Stage 1 with --refresh-knowledge to choose a newer one.`,
  'SNAPSHOT_PIN_UNAVAILABLE');

/**
 * Chooses the folder to read.
 *   with a pin     exactly the pinned version; anything else is an error, never a fallback
 *   without a pin  the current version (current.json), else a legacy cache, else null (no cache yet)
 * @returns {{dir: string, versionId: string, kind: 'version'|'legacy'}|null}
 */
function resolve(sourceDir, { pin = null, label = 'source' } = {}) {
  if (pin) {
    if (pin.versionId === LEGACY) {
      const m = legacyManifest(sourceDir);
      if (!m || m.commit !== pin.commit) throw unavailable(label, pin, 'the cache that held it was replaced');
      // Until the first version is promoted the legacy files ARE the current cache. After that, the legacy files stay
      // exactly where they were (never moved or rewritten) and a pin to them reads their archived copy.
      if (!readCurrent(sourceDir)) return { dir: sourceDir, versionId: LEGACY, kind: 'legacy' };
      const copy = path.join(versionsDir(sourceDir), versionIdOf(m.commit, m.definitionSha256));
      if (isRealDir(copy, sourceDir)) return { dir: copy, versionId: LEGACY, kind: 'legacy' };
      throw unavailable(label, pin, 'its archived copy is missing');
    }
    if (!VERSION_ID_RE.test(String(pin.versionId))) throw unavailable(label, pin, 'its version id is not valid');
    const dir = path.join(versionsDir(sourceDir), pin.versionId);
    if (!isRealDir(dir, sourceDir)) throw unavailable(label, pin, 'its folder is missing');
    const m = readJson(path.join(dir, 'manifest.json'));
    if (!m || (pin.commit && m.commit !== pin.commit)) throw unavailable(label, pin, 'its content does not match the pinned commit');
    return { dir, versionId: pin.versionId, kind: 'version' };
  }
  const cur = readCurrent(sourceDir);
  if (cur) {
    const dir = path.join(versionsDir(sourceDir), cur.versionId);
    if (isRealDir(dir, sourceDir)) return { dir, versionId: cur.versionId, kind: 'version' };
  }
  if (legacyManifest(sourceDir)) return { dir: sourceDir, versionId: LEGACY, kind: 'legacy' };
  return null;
}

/** Version folders on disk (names only), whether or not they are intact. */
function listVersions(sourceDir) {
  let names = [];
  try { names = fs.readdirSync(versionsDir(sourceDir)); } catch { return []; }
  return names.filter((n) => VERSION_ID_RE.test(n) && isRealDir(path.join(versionsDir(sourceDir), n), sourceDir)).sort();
}

function renameRetry(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try { fs.renameSync(from, to); return; } catch (err) {
      if (!TRANSIENT.has(err.code) || attempt >= 40) throw err;
      sleepSync(25); // Windows: a scanner can hold a just-written folder for a moment
    }
  }
}

/**
 * Before the first version is promoted over a cache written before versions existed, that cache is COPIED (never moved)
 * into versions/, so a run pinned to it keeps a stable folder. The legacy files themselves are left exactly as they are.
 */
function archiveLegacy(sourceDir) {
  if (readCurrent(sourceDir)) return null;
  const m = legacyManifest(sourceDir);
  if (!m || typeof m.commit !== 'string' || typeof m.definitionSha256 !== 'string') return null;
  const id = versionIdOf(m.commit, m.definitionSha256);
  if (!VERSION_ID_RE.test(id)) return null;
  const target = path.join(versionsDir(sourceDir), id);
  if (fs.existsSync(target)) return id;
  fs.mkdirSync(versionsDir(sourceDir), { recursive: true });
  const tmp = path.join(sourceDir, `.legacy-copy-${process.pid}-${Date.now()}`);
  try {
    fs.mkdirSync(tmp, { recursive: true });
    for (const n of ['docs', 'meta', 'index.json', 'manifest.json']) {
      const from = path.join(sourceDir, n);
      if (fs.existsSync(from)) fs.cpSync(from, path.join(tmp, n), { recursive: true, dereference: false });
    }
    renameRetry(tmp, target);
  } catch (err) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
    throw err;
  }
  return id;
}

function writeCurrent(sourceDir, { versionId, commit, fingerprint, now }) {
  if (hooks.beforeCurrentWrite) hooks.beforeCurrentWrite();
  writeJsonAtomic(currentFile(sourceDir), { schema: CURRENT_SCHEMA, versionId, commit, definitionSha256: fingerprint, updatedAt: now.toISOString() });
}

/**
 * Makes a completed staging folder the current version. The staging folder is renamed into versions/ (one atomic rename),
 * then current.json is replaced (one atomic rename). If the version already exists and is intact, the staging folder is
 * discarded and the pointer simply moves to it; if it exists but is not intact, it is set aside and restored if the
 * replacement fails. Any failure leaves current.json unchanged.
 */
function promote({ base, dir: sourceDir, staged, commit, fingerprint, isIntact, now = new Date() }) {
  const versionId = versionIdOf(commit, fingerprint);
  archiveLegacy(sourceDir);
  fs.mkdirSync(versionsDir(sourceDir), { recursive: true });
  const target = path.join(versionsDir(sourceDir), versionId);
  let aside = null;
  if (fs.existsSync(target)) {
    if (isIntact && isIntact(target)) {
      cache.removeTree(base, staged);
      writeCurrent(sourceDir, { versionId, commit, fingerprint, now });
      return { versionId, reused: true };
    }
    aside = path.join(sourceDir, `.trash-${process.pid}-${Date.now()}`);
    renameRetry(target, aside);
  }
  try {
    if (hooks.beforeVersionMove) hooks.beforeVersionMove();
    renameRetry(staged, target);
  } catch (err) {
    if (aside) { try { renameRetry(aside, target); } catch { /* the set-aside copy stays where it is */ } }
    throw err;
  }
  try { writeCurrent(sourceDir, { versionId, commit, fingerprint, now }); } catch (err) {
    // The new version is complete and stays; the pointer did not move, so nothing any reader sees has changed.
    if (aside) cache.removeTree(base, aside);
    throw err;
  }
  if (aside) cache.removeTree(base, aside);
  return { versionId, reused: false };
}

module.exports = { CURRENT_SCHEMA, VERSION_ID_RE, LEGACY, hooks, versionsDir, currentFile, versionIdOf, commitOfVersionId, readCurrent, legacyManifest, resolve, listVersions, promote, isRealDir };
