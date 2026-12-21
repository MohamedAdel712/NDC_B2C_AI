// Version store (ARCHITECTURE.md §6.1, IMPLEMENTATION-PLAN.md Phase 5): one verified, extracted copy of each
// installed release under <tool>/.versions/<version>/:
//
//   package/        the extracted package (extract.js), read-only by convention
//   release.json    the release metadata it was verified against
//   .verified       { payloadSha256, verifiedAt } — the hash of PAYLOAD-MANIFEST.json at verification
//
// Adding needs the three release files side by side (the tarball, release.json, SHA256SUMS): the tarball
// must match both published hashes, and release.json must match SHA256SUMS, before anything is extracted.
// A stored version is re-verified (every file against its payload manifest, and the manifest against
// .verified) before it is used, so a hand-edited store is detected. Removal never touches a protected
// version (pinned, active, previous) and makes a version disappear by one rename.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const semver = require('./semver');
const rm = require('./releaseMetadata');
const pm = require('./payloadManifest');
const ex = require('./extract');

const STORE = '.versions';
const VERIFIED = '.verified';

class StoreError extends Error {
  constructor(message, code = 'STORE_ERROR') { super(message); this.name = 'StoreError'; this.code = code; }
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const storeDir = (toolRoot) => path.join(toolRoot, STORE);
const isVersionName = (n) => semver.valid(n) || /^legacy-\d{8}(?:-\d+)?$/.test(n);

/** Reads and cross-checks the three release files in `dir` for `tarball`. */
function readReleaseFiles(tarball) {
  const dir = path.dirname(path.resolve(tarball));
  const name = path.basename(tarball);
  let sums;
  let releaseBytes;
  try {
    sums = rm.parseSha256Sums(fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8'));
    releaseBytes = fs.readFileSync(path.join(dir, 'release.json'));
  } catch (err) {
    throw new StoreError(`${name} must have release.json and SHA256SUMS beside it (download all three release files): ${err.message}`, 'RELEASE_FILES_MISSING');
  }
  if (sums.get('release.json') !== sha256(releaseBytes)) throw new StoreError('release.json does not match its SHA256SUMS line; nothing was extracted.', 'CHECKSUM_MISMATCH');
  if (!sums.has(name)) throw new StoreError(`SHA256SUMS does not list ${name}; nothing was extracted.`, 'CHECKSUM_MISMATCH');
  let release;
  try { release = JSON.parse(releaseBytes.toString('utf8')); } catch (err) { throw new StoreError(`release.json is not JSON: ${err.message}`, 'RELEASE_INVALID'); }
  const problems = rm.validate(release);
  if (problems.length) throw new StoreError(`release.json is invalid: ${problems.join('; ')}`, 'RELEASE_INVALID');
  if (release.artifact.file !== name) throw new StoreError(`release.json is for ${release.artifact.file}, not ${name}.`, 'RELEASE_INVALID');
  return { release, releaseBytes, expectedSha256: [sums.get(name), release.artifact.sha256] };
}

/**
 * Re-verifies a stored version. Returns { ok, version, problems, manifest }. A replacement of a damaged copy
 * (replace.js) swaps the folder by two renames; a reader that arrives between them waits briefly for it.
 */
function verify(toolRoot, version) {
  const dir = path.join(storeDir(toolRoot), version);
  const journal = path.join(storeDir(toolRoot), ex.INCOMING, `replace-${version}.json`);
  for (let i = 0; i < 30 && !fs.existsSync(dir) && fs.existsSync(journal); i += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  return verifyDir(dir, version);
}

/** Verifies the version folder `dir` (a stored version, or a staged one) as `version`. */
function verifyDir(dir, version) {
  const out = { ok: false, version, problems: [], manifest: null };
  let st;
  try { st = fs.lstatSync(dir); } catch { out.problems.push(`${version} is not in the store`); return out; }
  if (st.isSymbolicLink() || !st.isDirectory()) { out.problems.push(`${STORE}/${version} is not a plain folder`); return out; }
  const pkg = path.join(dir, 'package');
  let mfBytes;
  let verified;
  try {
    mfBytes = fs.readFileSync(path.join(pkg, pm.FILENAME));
    verified = JSON.parse(fs.readFileSync(path.join(dir, VERIFIED), 'utf8'));
  } catch (err) { out.problems.push(`${version}: ${err.code === 'ENOENT' ? `${path.basename(err.path || '')} is missing` : err.message}`); return out; }
  if (verified.payloadSha256 !== sha256(mfBytes)) out.problems.push(`${version}: ${pm.FILENAME} changed since it was verified`);
  try { out.manifest = JSON.parse(mfBytes.toString('utf8')); } catch (err) { out.problems.push(`${version}: ${pm.FILENAME} is not JSON`); return out; }
  if (out.manifest.version !== version && !version.startsWith('legacy-')) out.problems.push(`${version}: the stored package is version ${out.manifest.version}`);
  const v = pm.verify(pkg, out.manifest);
  if (!v.ok) out.problems.push(`${version}: ${pm.describe(v)}`);
  out.ok = out.problems.length === 0;
  return out;
}

/**
 * Adds the release whose tarball is `tarball` (with release.json and SHA256SUMS beside it) to the store.
 * An already stored version is re-verified and kept, never overwritten.
 */
function add(toolRoot, tarball, { now = new Date(), extractImpl = ex.extract, origin = null } = {}) {
  const { release, releaseBytes, expectedSha256 } = readReleaseFiles(tarball);
  const dest = path.join(storeDir(toolRoot), release.version);
  // A folder without .verified was never completed (an addition interrupted before additions were atomic, or a
  // folder made by hand); it was never usable, so it is set aside and the release added again. Callers hold
  // the operation lock.
  if (incomplete(toolRoot, release.version)) remove(toolRoot, release.version);
  if (fs.existsSync(dest)) {
    const v = verify(toolRoot, release.version);
    if (!v.ok) throw new StoreError(`${release.version} is already in the store but fails verification (${v.problems.join('; ')}); it is never overwritten. Remove the folder .versions/${release.version}/ by hand in a maintenance window, then add it again.`, 'STORE_DAMAGED');
    // The same version number must be the same release: a stored copy from another build (for example a
    // local `release:build --allow-dirty`) is never silently used in place of the one being added.
    let stored = null;
    try { stored = JSON.parse(fs.readFileSync(path.join(dest, 'release.json'), 'utf8')); } catch { /* checked below */ }
    if (!stored || !stored.artifact || stored.artifact.sha256 !== release.artifact.sha256) {
      throw new StoreError(`${release.version} is already in the store from a different build (its tarball hash differs from ${path.basename(tarball)}); it is never overwritten. Remove the folder .versions/${release.version}/ by hand in a maintenance window, then add it again.`, 'STORE_CONFLICT');
    }
    return { version: release.version, dir: dest, added: false };
  }
  const s = stage(toolRoot, tarball, { now, extractImpl, origin, files: { release, releaseBytes, expectedSha256 } });
  return { version: release.version, dir: s.dir, added: true, warning: s.warning };
}

/**
 * Extracts and verifies the release into a complete version folder: the package, release.json and .verified,
 * read-only (W2a). It appears at `dest` (default: its place in the store) by one rename, complete or not at
 * all. replace.js stages into .incoming/ instead.
 */
function stage(toolRoot, tarball, { now = new Date(), extractImpl = ex.extract, origin = null, dest = null, files = null } = {}) {
  const { release, releaseBytes, expectedSha256 } = files || readReleaseFiles(tarball);
  let warning = null;
  const finish = (dir, packageDir) => {
    fs.writeFileSync(path.join(dir, 'release.json'), releaseBytes);
    const mfBytes = fs.readFileSync(path.join(packageDir, pm.FILENAME));
    fs.writeFileSync(path.join(dir, VERIFIED), `${JSON.stringify({ payloadSha256: sha256(mfBytes), verifiedAt: now.toISOString(), ...(origin ? { origin } : {}) }, null, 2)}\n`);
    warning = protectFiles(dir);
  };
  const x = extractImpl({ tarball, expectedSha256, storeDir: storeDir(toolRoot), version: release.version, finish, ...(dest ? { dest } : {}) });
  return { version: release.version, dir: x.dir, warning, release };
}

/**
 * W2a: every file inside a version folder is made read-only before the folder becomes visible, so an
 * accidental edit fails instead of silently breaking rollback and repair from that copy. Only files inside
 * the version folder: never manager.json, the live tree, journals, state or consumer files. Not a security
 * boundary (the same user can clear the attribute); doctor detects a changed copy and --replace-damaged
 * restores it. Returns a warning when the attribute could not be set, or null; the addition continues.
 */
function protectFiles(dir) {
  let failed = 0;
  let first = null;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) { try { fs.chmodSync(p, 0o444); } catch (err) { failed += 1; first = first || `${e.name}: ${err.code || err.message}`; } }
    }
  };
  try { walk(dir); } catch (err) { failed += 1; first = first || (err.code || err.message); }
  return failed ? `${failed} stored file(s) could not be made read-only (${first}); the copy is still verified before use` : null;
}

/** A stored release folder that was never completed: it has no .verified. Legacy snapshots are never counted. */
function incomplete(toolRoot, version) {
  if (!semver.valid(version)) return false;
  const dir = path.join(storeDir(toolRoot), version);
  try { if (!fs.lstatSync(dir).isDirectory()) return false; } catch { return false; }
  return !fs.existsSync(path.join(dir, VERIFIED));
}

/** Stored versions, newest first (SemVer order; legacy snapshots last). Read-only and cheap: no re-hash. */
function list(toolRoot) {
  let names = [];
  try { names = fs.readdirSync(storeDir(toolRoot)); } catch { return []; }
  const versions = names.filter(isVersionName);
  const rel = versions.filter(semver.valid).sort((a, b) => semver.compare(b, a));
  return [...rel, ...versions.filter((n) => !semver.valid(n)).sort().reverse()].map((version) => {
    let release = null;
    try { release = JSON.parse(fs.readFileSync(path.join(storeDir(toolRoot), version, 'release.json'), 'utf8')); } catch { /* legacy or damaged */ }
    return { version, channel: release ? release.channel : null, dir: path.join(storeDir(toolRoot), version) };
  });
}

/**
 * Removes a stored version. `protect` lists versions that must never be removed (pinned manager, active,
 * previous — ARCHITECTURE.md §14.4 rule 7). The folder is first renamed into .incoming/ (one rename: it
 * stops being a stored version at once), then deleted.
 */
function remove(toolRoot, version, { protect = [] } = {}) {
  if (!isVersionName(version)) throw new StoreError(`Not a stored version name: ${JSON.stringify(version)}`, 'INVALID_ARGUMENT');
  if (protect.includes(version)) throw new StoreError(`${version} is protected (pinned, active or previous) and is never removed.`, 'PROTECTED');
  const dir = path.join(storeDir(toolRoot), version);
  if (!fs.existsSync(dir)) throw new StoreError(`${version} is not in the store.`, 'NOT_FOUND');
  const incoming = path.join(storeDir(toolRoot), ex.INCOMING);
  fs.mkdirSync(incoming, { recursive: true });
  const aside = path.join(incoming, `rm-${version}-${crypto.randomBytes(4).toString('hex')}`);
  ex.renameRetry(dir, aside);
  fs.rmSync(aside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  return { version, removed: true };
}

module.exports = { STORE, VERIFIED, StoreError, storeDir, readReleaseFiles, add, verify, list, remove, isVersionName, incomplete, verifyDir, protectFiles, stage, sha256 };
