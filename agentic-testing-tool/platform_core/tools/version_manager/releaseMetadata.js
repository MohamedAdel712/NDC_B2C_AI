// Release metadata (ARCHITECTURE.md §4.4): `release.json`, published beside the tarball, and `SHA256SUMS`
// in `sha256sum` format. The tarball's SHA-256 must match both before anything is extracted (§4.5).

'use strict';

const semver = require('./semver');

const SCHEMA = 'agentic-testing-release/1';
const CHANNELS = ['stable', 'prerelease'];
const HEX64 = /^[0-9a-f]{64}$/;

class ReleaseError extends Error {
  constructor(message, problems = []) { super(message); this.name = 'ReleaseError'; this.code = 'RELEASE_INVALID'; this.problems = problems; }
}

const isRange = (r) => { try { semver.parseRange(r); return true; } catch { return false; } };

/** Specific problems with a release.json object (empty when valid). */
function validate(r) {
  const p = [];
  if (!r || typeof r !== 'object' || Array.isArray(r)) return ['release.json is not a JSON object'];
  if (r.schema !== SCHEMA) p.push(`schema must be "${SCHEMA}", got ${JSON.stringify(r.schema)}`);
  if (!semver.valid(r.version)) p.push(`version ${JSON.stringify(r.version)} is not a valid version`);
  else {
    if (r.tag !== `v${r.version}`) p.push(`tag must be "v${r.version}", got ${JSON.stringify(r.tag)}`);
    const pre = semver.parse(r.version).prerelease.length > 0;
    if (!CHANNELS.includes(r.channel)) p.push(`channel must be one of ${CHANNELS.join(', ')}, got ${JSON.stringify(r.channel)}`);
    else if (pre !== (r.channel === 'prerelease')) p.push(`channel "${r.channel}" does not match version ${r.version} (${pre ? 'a pre-release' : 'not a pre-release'})`);
  }
  if (!/^[0-9a-f]{7,40}$/.test(r.commit || '')) p.push(`commit must be a hexadecimal commit id, got ${JSON.stringify(r.commit)}`);
  if (typeof r.publishedAt !== 'string' || Number.isNaN(Date.parse(r.publishedAt)) || !/Z$/.test(r.publishedAt)) p.push('publishedAt must be an ISO-8601 UTC time');
  const a = r.artifact;
  if (!a || typeof a !== 'object') p.push('artifact is missing');
  else {
    const expected = semver.valid(r.version) ? `agentic-ai-testing-platform-${r.version}.tgz` : null;
    if (typeof a.file !== 'string' || (expected && a.file !== expected)) p.push(`artifact.file must be "${expected}", got ${JSON.stringify(a.file)}`);
    if (!HEX64.test(a.sha256 || '')) p.push('artifact.sha256 must be 64 lowercase hex characters');
    if (!Number.isSafeInteger(a.size) || a.size <= 0) p.push('artifact.size must be a positive integer');
  }
  if (!r.requires || typeof r.requires !== 'object') p.push('requires is missing');
  else if (!isRange(r.requires.node)) p.push(`requires.node ${JSON.stringify(r.requires.node)} is not a supported range`);
  const c = r.compatibility;
  if (!c || typeof c !== 'object') p.push('compatibility is missing');
  else {
    if (!isRange(c.upgradeFrom)) p.push(`compatibility.upgradeFrom ${JSON.stringify(c.upgradeFrom)} is not a supported range`);
    if (typeof c.breaking !== 'boolean') p.push('compatibility.breaking must be true or false');
    if (!Array.isArray(c.migrations)) p.push('compatibility.migrations must be an array');
  }
  if (typeof r.notes !== 'string') p.push('notes must be a string');
  return p;
}

/** Builds and validates a release.json object. */
function build(fields) {
  const r = { schema: SCHEMA, ...fields };
  const problems = validate(r);
  if (problems.length) throw new ReleaseError(`release.json is invalid: ${problems.join('; ')}`, problems);
  return r;
}

/** `sha256sum`-format text: "<hex>  <file>\n" per entry, sorted by file name. */
function formatSha256Sums(entries) {
  return entries
    .map((e) => {
      if (!HEX64.test(e.sha256 || '')) throw new ReleaseError(`SHA256SUMS: ${e.file} has no valid sha256`);
      if (typeof e.file !== 'string' || !e.file || /[\r\n/\\]/.test(e.file)) throw new ReleaseError(`SHA256SUMS: invalid file name ${JSON.stringify(e.file)}`);
      return e;
    })
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
    .map((e) => `${e.sha256}  ${e.file}\n`)
    .join('');
}

/** Parses SHA256SUMS strictly into Map(file → sha256). Any malformed or duplicate line throws. */
function parseSha256Sums(text) {
  const out = new Map();
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  lines.forEach((line, i) => {
    const m = /^([0-9a-f]{64}) [ *]([^/\\]+)$/.exec(line);
    if (!m) throw new ReleaseError(`SHA256SUMS line ${i + 1} is malformed: ${JSON.stringify(line)}`);
    if (out.has(m[2])) throw new ReleaseError(`SHA256SUMS lists ${m[2]} twice`);
    out.set(m[2], m[1]);
  });
  return out;
}

module.exports = { SCHEMA, CHANNELS, ReleaseError, validate, build, formatSha256Sums, parseSha256Sums };
