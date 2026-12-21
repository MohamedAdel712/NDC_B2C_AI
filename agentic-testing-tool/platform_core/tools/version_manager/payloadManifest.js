// Payload manifest (ARCHITECTURE.md §4.3): the exact file list of a release, with each file's SHA-256 and
// size. Generated at pack time into the package as PAYLOAD-MANIFEST.json (Phase 2); used after
// extraction and before every activation to prove a stored version is exactly what was released.
//
// Content is hashed as bytes: no line-ending or encoding normalisation, so a CRLF/LF change is a change.
// The manifest never lists itself.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const semver = require('./semver');
const { checkPaths } = require('./pathRules');

const SCHEMA = 'agentic-testing-payload/1';
const FILENAME = 'PAYLOAD-MANIFEST.json';

class ManifestError extends Error {
  constructor(message, problems = []) { super(message); this.name = 'ManifestError'; this.code = 'MANIFEST_INVALID'; this.problems = problems; }
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const toPosix = (p) => p.split(path.sep).join('/');

/**
 * Every regular file below `root` as a sorted relative POSIX path. Symlinks, junctions and other
 * non-regular entries are refused, not followed.
 */
function listFiles(root, { fsImpl = fs } = {}) {
  const out = [];
  const walk = (dir, rel) => {
    for (const name of fsImpl.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = fsImpl.lstatSync(abs);
      if (st.isSymbolicLink()) throw new ManifestError(`${r} is a symbolic link or junction`, [r]);
      if (st.isDirectory()) walk(abs, r);
      else if (st.isFile()) out.push(r);
      else throw new ManifestError(`${r} is not a regular file or folder`, [r]);
    }
  };
  walk(root, '');
  return out.sort();
}

/** Structural problems of a manifest object (empty when it is well-formed). */
function validate(m) {
  const p = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return ['manifest is not a JSON object'];
  if (m.schema !== SCHEMA) p.push(`schema must be "${SCHEMA}", got ${JSON.stringify(m.schema)}`);
  if (typeof m.name !== 'string' || !m.name) p.push('name is missing');
  if (!semver.valid(m.version)) p.push(`version ${JSON.stringify(m.version)} is not a valid version`);
  if (!Array.isArray(m.files)) { p.push('files must be an array'); return p; }
  const seen = new Set();
  m.files.forEach((f, i) => {
    if (!f || typeof f !== 'object') { p.push(`files[${i}] is not an object`); return; }
    if (typeof f.path !== 'string') { p.push(`files[${i}].path is missing`); return; }
    if (seen.has(f.path)) p.push(`${f.path}: listed twice`);
    seen.add(f.path);
    if (f.path === FILENAME) p.push(`${f.path}: the manifest must not list itself`);
    if (!/^[0-9a-f]{64}$/.test(f.sha256 || '')) p.push(`${f.path}: sha256 must be 64 lowercase hex characters`);
    if (!Number.isSafeInteger(f.size) || f.size < 0) p.push(`${f.path}: size must be a non-negative integer`);
  });
  p.push(...checkPaths(m.files.filter((f) => f && typeof f.path === 'string').map((f) => f.path)));
  return p;
}

/**
 * Builds a manifest for `files` (relative POSIX paths) under `root`. `meta` supplies name, version and
 * any further top-level fields (commit, builtFrom, requires, contracts, compatibility, manager).
 */
function build({ root, files, meta, fsImpl = fs }) {
  if (!meta || typeof meta !== 'object') throw new ManifestError('build requires meta (name, version, …)');
  const list = [...new Set(files.map((f) => toPosix(f)))].filter((f) => f !== FILENAME).sort();
  const entries = list.map((rel) => {
    const abs = path.join(root, ...rel.split('/'));
    const st = fsImpl.lstatSync(abs);
    if (!st.isFile()) throw new ManifestError(`${rel} is not a regular file`, [rel]);
    const buf = fsImpl.readFileSync(abs);
    return { path: rel, sha256: sha256(buf), size: buf.length };
  });
  const m = { schema: SCHEMA, ...meta, files: entries };
  const problems = validate(m);
  if (problems.length) throw new ManifestError(`Payload manifest is invalid: ${problems.join('; ')}`, problems);
  return m;
}

/**
 * Compares the files under `root` with `manifest`. `ignore` lists relative paths that may exist but are
 * not part of the payload (the manifest file itself). Returns { ok, missing, extra, changed, problems }.
 */
function verify(root, manifest, { ignore = [FILENAME], fsImpl = fs } = {}) {
  const problems = validate(manifest);
  const result = { ok: false, missing: [], extra: [], changed: [], problems };
  if (problems.length) return result;
  let actual;
  try { actual = listFiles(root, { fsImpl }).filter((p) => !ignore.includes(p)); } catch (err) {
    problems.push(err.message);
    return result;
  }
  const want = new Map(manifest.files.map((f) => [f.path, f]));
  const have = new Set(actual);
  result.missing = [...want.keys()].filter((p) => !have.has(p)).sort();
  result.extra = actual.filter((p) => !want.has(p)).sort();
  problems.push(...checkPaths(actual));
  for (const p of actual) {
    const f = want.get(p);
    if (!f) continue;
    const buf = fsImpl.readFileSync(path.join(root, ...p.split('/')));
    if (buf.length !== f.size || sha256(buf) !== f.sha256) result.changed.push(p);
  }
  result.ok = !result.missing.length && !result.extra.length && !result.changed.length && !problems.length;
  return result;
}

/** One-line summary of a failed verify, naming paths. */
function describe(r) {
  const parts = [];
  if (r.missing.length) parts.push(`missing: ${r.missing.join(', ')}`);
  if (r.extra.length) parts.push(`not in the manifest: ${r.extra.join(', ')}`);
  if (r.changed.length) parts.push(`changed: ${r.changed.join(', ')}`);
  if (r.problems.length) parts.push(r.problems.join('; '));
  return parts.join(' · ');
}

module.exports = { SCHEMA, FILENAME, ManifestError, listFiles, validate, build, verify, describe, sha256 };
