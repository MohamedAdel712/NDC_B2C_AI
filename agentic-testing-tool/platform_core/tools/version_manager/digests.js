// Release digest registry (D5 / QA F-02, decided 2026-11-29: option B). `release-digests.json` on the release
// branch lists the tarball SHA-256 of every published release, each added by a reviewed pull request after the
// release workflow built it. The publish job refuses a tarball that is not listed; an installer accepts a
// release without a build attestation only when its tarball's SHA-256 is listed there. Someone who replaces
// release assets cannot also change this file without a reviewed change to the release branch.
//
//   { "format": 1, "releases": { "2.1.0": "<64 hex>" } }

'use strict';

const FILE = 'release-digests.json';
/** The branch releases are tagged from (RELEASING.md); the registry is read from it, never from a tag. */
const REF = 'main';
const FORMAT = 1;

class DigestError extends Error {
  constructor(message, code = 'REGISTRY_INVALID') { super(message); this.name = 'DigestError'; this.code = code; }
}

/** Parses and validates the registry text. Throws DigestError. */
function parse(text) {
  let j;
  try { j = JSON.parse(text); } catch (err) { throw new DigestError(`${FILE} is not JSON (${err.message}).`); }
  if (!j || j.format !== FORMAT || !j.releases || typeof j.releases !== 'object' || Array.isArray(j.releases)) {
    throw new DigestError(`${FILE} must be {"format": ${FORMAT}, "releases": {"<version>": "<sha256>"}}.`);
  }
  // JSON.parse keeps the last of two equal keys, so a version listed twice could silently change its digest
  // in a pull request that only adds lines. Every key in the file must be unique.
  const seen = new Set();
  for (const m of text.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)) {
    if (seen.has(m[1])) throw new DigestError(`${FILE} lists ${JSON.stringify(m[1])} more than once; a registered digest is never changed.`);
    seen.add(m[1]);
  }
  const semver = require('./semver');
  for (const [v, h] of Object.entries(j.releases)) {
    if (!semver.valid(v)) throw new DigestError(`${FILE}: ${JSON.stringify(v)} is not a version.`);
    if (typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h)) throw new DigestError(`${FILE}: the digest of ${v} is not a lowercase SHA-256.`);
  }
  return j;
}

/**
 * Whether `sha256` is the registered tarball digest of `version`.
 * @returns {{ok: boolean, registered: string|null}}
 */
function check(text, version, sha256) {
  const j = parse(text);
  const registered = Object.prototype.hasOwnProperty.call(j.releases, version) ? j.releases[version] : null;
  return { ok: registered === sha256, registered };
}

module.exports = { FILE, REF, FORMAT, DigestError, parse, check };
