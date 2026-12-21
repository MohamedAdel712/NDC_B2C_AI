// Replacement of a damaged stored version (W2c): `doctor --replace-damaged --from <tgz>`.
//
// A stored copy that fails verification (an edited or deleted file) disables rollback to it and repairs with
// it. This replaces it with a fresh, verified copy of exactly the same build, without ever leaving the store
// without that version:
//
//   checks   release files consistent (digests in release.json and SHA256SUMS, checked again on extraction),
//            the version is in the store and fails verification, it is not the active version or the code
//            running this command, the stored release.json is readable and names the same build;
//   stage    extract into .versions/.incoming/replace-<v>-staged-<hex>/ and verify it (store.stage: the same
//            path as an addition, read-only files);
//   journal  .versions/.incoming/replace-<v>.json is written before anything in the store moves;
//   swap     rename <v> → .incoming/replace-<v>-aside-<hex>, rename the staged copy → <v>, verify, delete the
//            set-aside copy, delete the journal.
//
// The caller holds the installation's operation lock. A process killed at any point is finished by recover()
// (doctor --repair): the store ends with exactly one verified <v>, or with the old copy restored. Only
// .versions/<v> and .versions/.incoming/ are touched: never the live tree, manager.json, the history (except
// one entry recording the repair) or project data.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const store = require('./store');
const ex = require('./extract');
const rm = require('./releaseMetadata');

const FORMAT = 1;

class ReplaceError extends Error {
  constructor(message, code = 'REPLACE_REFUSED') { super(message); this.name = 'ReplaceError'; this.code = code; }
}

const incomingDir = (toolRoot) => path.join(store.storeDir(toolRoot), ex.INCOMING);
const journalPath = (toolRoot, version) => path.join(incomingDir(toolRoot), `replace-${version}.json`);
const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

/** The payload hash a version folder recorded at verification, or null. */
function recordedPayload(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, store.VERIFIED), 'utf8')).payloadSha256 || null; } catch { return null; }
}

/** The stored version the running code comes from in this installation, or null (a clone, another installation). */
function runningStoreVersion(toolRoot) {
  const rel = path.relative(store.storeDir(toolRoot), path.resolve(__dirname, '..', '..', '..')).split(path.sep);
  return rel.length === 2 && rel[1] === 'package' && !rel[0].startsWith('..') ? rel[0] : null;
}

/**
 * Replaces the damaged stored copy of the release whose files are beside `tarball`.
 * @returns {{replaced: boolean, version: string, message: string}}
 */
function replaceDamaged(toolRoot, tarball, { now = new Date(), activeVersion = null, hooks = {}, extractImpl } = {}) {
  // An earlier interrupted replacement is finished first, so there is never more than one in flight.
  const recovered = recover(toolRoot);
  const files = store.readReleaseFiles(tarball); // release.json ↔ SHA256SUMS; the tarball digests are checked on extraction
  const version = files.release.version;
  const dir = path.join(store.storeDir(toolRoot), version);
  if (!fs.existsSync(dir)) throw new ReplaceError(`${version} is not in the version store, so there is nothing to replace; add it with \`update --from\`. Nothing was changed.`, 'NOT_FOUND');
  if (store.incomplete(toolRoot, version)) throw new ReplaceError(`.versions/${version}/ is an incomplete addition, not a damaged copy: \`doctor --repair\` removes it, then add the release again. Nothing was changed.`, 'INCOMPLETE');
  if (version === activeVersion) throw new ReplaceError(`${version} is the active version; its stored copy is not replaced while it is live. Install another release first. Nothing was changed.`, 'ACTIVE');
  if (version === runningStoreVersion(toolRoot)) throw new ReplaceError(`This command runs from the stored ${version}; run it from another version manager or a clone. Nothing was changed.`, 'RUNNING');
  const current = store.verify(toolRoot, version);
  if (current.ok) return { replaced: false, version, message: `The stored ${version} verifies; nothing to replace.`, recovered };

  // The same build: the stored release.json must be readable and name the tarball being supplied.
  let stored;
  try { stored = JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8')); } catch (err) {
    throw new ReplaceError(`The stored ${version}/release.json cannot be read (${err.code || err.message}), so the build it held cannot be confirmed. Nothing was changed. Remove .versions/${version}/ by hand in a maintenance window, then add the release with \`update --from\`.`, 'STORED_RELEASE_UNREADABLE');
  }
  const problems = rm.validate(stored);
  if (problems.length) throw new ReplaceError(`The stored ${version}/release.json is invalid (${problems.join('; ')}). Nothing was changed. Remove .versions/${version}/ by hand in a maintenance window, then add the release with \`update --from\`.`, 'STORED_RELEASE_UNREADABLE');
  if (stored.version !== version) throw new ReplaceError(`The stored ${version}/release.json is for ${stored.version}. Nothing was changed.`, 'VERSION_MISMATCH');
  if (stored.artifact.sha256 !== files.release.artifact.sha256) {
    throw new ReplaceError(`${path.basename(tarball)} is another build of ${version} than the stored one (tarball SHA-256 ${files.release.artifact.sha256}, stored ${stored.artifact.sha256}). Nothing was changed.`, 'BUILD_MISMATCH');
  }

  // Stage and verify, with the origin the stored copy recorded (the same checks as the addition that made it).
  const hex = crypto.randomBytes(4).toString('hex');
  const staged = path.join(incomingDir(toolRoot), `replace-${version}-staged-${hex}`);
  const aside = path.join(incomingDir(toolRoot), `replace-${version}-aside-${hex}`);
  let origin = null;
  try { origin = JSON.parse(fs.readFileSync(path.join(dir, store.VERIFIED), 'utf8')).origin || null; } catch { /* unrecorded */ }
  fs.mkdirSync(incomingDir(toolRoot), { recursive: true });
  try {
    store.stage(toolRoot, tarball, { now, origin, dest: staged, files, ...(extractImpl ? { extractImpl } : {}) });
  } catch (err) { rmrf(staged); throw err; }
  const v = store.verifyDir(staged, version);
  if (!v.ok) { rmrf(staged); throw new ReplaceError(`The fresh copy of ${version} fails verification (${v.problems.join('; ')}). Nothing was changed.`, 'STAGED_INVALID'); }
  const payloadSha256 = recordedPayload(staged);

  // Journal first; then the two renames. Every later state is recoverable from the journal and the folders.
  const journal = journalPath(toolRoot, version);
  fs.writeFileSync(journal, `${JSON.stringify({ format: FORMAT, version, staged: path.basename(staged), aside: path.basename(aside), payloadSha256, at: now.toISOString() }, null, 2)}\n`, { flag: 'wx' });
  if (hooks.afterJournal) hooks.afterJournal();
  ex.renameRetry(dir, aside);
  if (hooks.afterAside) hooks.afterAside();
  ex.renameRetry(staged, dir);
  if (hooks.afterPlace) hooks.afterPlace();
  finish(toolRoot, version, { payloadSha256, aside, staged, journal });
  return { replaced: true, version, message: `Replaced the damaged stored ${version} with a verified copy of the same build.`, recovered };
}

/** Step 4: the new copy is in place and verifies → the set-aside copy and the journal go. Otherwise restore. */
function finish(toolRoot, version, { payloadSha256, aside, staged, journal }) {
  const dir = path.join(store.storeDir(toolRoot), version);
  const good = (p) => store.verifyDir(p, version).ok && recordedPayload(p) === payloadSha256;
  if (fs.existsSync(dir) && good(dir)) {
    rmrf(aside);
  } else if (fs.existsSync(aside)) {
    // The placed copy is wrong: put the old one back (it is no worse than before), and keep nothing else.
    if (fs.existsSync(dir)) ex.renameRetry(dir, `${staged}-rejected`);
    ex.renameRetry(aside, dir);
    rmrf(`${staged}-rejected`);
  }
  rmrf(staged);
  fs.rmSync(journal, { force: true });
}

/**
 * Finishes every interrupted replacement from its journal (doctor --repair, and before a new replacement).
 * Deterministic, by what is on disk:
 *   <v> present, set-aside absent  → nothing moved yet (or already done): discard the staging;
 *   <v> absent,  set-aside present → put the staged copy in place if it verifies against the journal, otherwise
 *                                    the set-aside copy; never leave <v> absent;
 *   both present                   → keep the new copy if it verifies, otherwise restore the set-aside copy.
 * An unreadable journal is refused: everything is kept and reported.
 * @returns {string[]} what was done
 */
function recover(toolRoot) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(incomingDir(toolRoot)); } catch { return out; }
  for (const name of names.filter((n) => /^replace-.+\.json$/.test(n))) {
    const journal = path.join(incomingDir(toolRoot), name);
    let j;
    try { j = JSON.parse(fs.readFileSync(journal, 'utf8')); } catch { j = null; }
    const version = j && j.version;
    if (!j || j.format !== FORMAT || !store.isVersionName(version) || name !== `replace-${version}.json`
      || typeof j.staged !== 'string' || typeof j.aside !== 'string' || !/^[0-9a-f]{64}$/.test(String(j.payloadSha256))
      || j.staged !== path.basename(j.staged) || j.aside !== path.basename(j.aside)) {
      throw new ReplaceError(`The replacement journal .versions/${ex.INCOMING}/${name} cannot be read; nothing was changed and every copy is kept. Inspect .versions/${ex.INCOMING}/ and restore .versions/<version>/ by hand (the replace-*-aside-* folder is the earlier copy).`, 'JOURNAL_UNREADABLE');
    }
    const dir = path.join(store.storeDir(toolRoot), version);
    const staged = path.join(incomingDir(toolRoot), j.staged);
    const aside = path.join(incomingDir(toolRoot), j.aside);
    const good = (p) => fs.existsSync(p) && store.verifyDir(p, version).ok && recordedPayload(p) === j.payloadSha256;
    if (fs.existsSync(dir) && !fs.existsSync(aside)) {
      rmrf(staged);
      fs.rmSync(journal, { force: true });
      out.push(`Version store: an interrupted replacement of ${version} had not moved anything; its staging was discarded.`);
      continue;
    }
    if (!fs.existsSync(dir)) {
      if (good(staged)) ex.renameRetry(staged, dir);
      else if (fs.existsSync(aside)) ex.renameRetry(aside, dir);
      else throw new ReplaceError(`The interrupted replacement of ${version} left neither a verified new copy nor the earlier one; nothing was changed. Add the release again with \`update --from\`.`, 'JOURNAL_UNREADABLE');
    }
    const placedNew = !fs.existsSync(aside) ? false : good(dir);
    finish(toolRoot, version, { payloadSha256: j.payloadSha256, aside, staged, journal });
    out.push(placedNew
      ? `Version store: finished the interrupted replacement of ${version}; the verified new copy is in place.`
      : `Version store: an interrupted replacement of ${version} was reversed; the earlier copy is back in place.`);
  }
  return out;
}

/** Interrupted replacements, for doctor's report (read-only). */
function pending(toolRoot) {
  try { return fs.readdirSync(incomingDir(toolRoot)).filter((n) => /^replace-.+\.json$/.test(n)); } catch { return []; }
}

module.exports = { ReplaceError, replaceDamaged, recover, pending, journalPath };
