// Live version markers (ARCHITECTURE.md §13.2): `.platform-version.json` in platform_core/ and
// workflows_and_pipelines/, written into the staged copy before it is renamed into place (Phase 4, T2). They
// are the only source of "active version"; .version-state.json holds history only.
//
// Both markers must exist and agree (same version and transaction); otherwise every version command stops
// until `doctor --repair` has run.

'use strict';

const fs = require('fs');
const path = require('path');

const MARKER = '.platform-version.json';
const LIVE = ['platform_core', 'workflows_and_pipelines'];

/**
 * The active version of the installation at `toolRoot`.
 * @returns {{state: 'ok'|'none'|'inconsistent', version: string|null, txid: string|null, payloadSha256: string|null, problems: string[]}}
 *   'none': no marker at all (an installation made before versioning, or a fresh one never upgraded)
 */
function active(toolRoot) {
  const read = LIVE.map((d) => {
    try { return JSON.parse(fs.readFileSync(path.join(toolRoot, d, MARKER), 'utf8')); } catch (err) { return err.code === 'ENOENT' ? null : { invalid: err.message }; }
  });
  const out = { state: 'ok', version: null, txid: null, payloadSha256: null, problems: [] };
  if (read.every((m) => m === null)) { out.state = 'none'; return out; }
  read.forEach((m, i) => {
    if (m === null) out.problems.push(`${LIVE[i]}/${MARKER} is missing`);
    else if (m.invalid) out.problems.push(`${LIVE[i]}/${MARKER} is not JSON (${m.invalid})`);
    else if (typeof m.version !== 'string') out.problems.push(`${LIVE[i]}/${MARKER} names no version`);
  });
  const [a, b] = read;
  if (!out.problems.length && (a.version !== b.version || a.txid !== b.txid || (a.payloadSha256 || null) !== (b.payloadSha256 || null))) {
    out.problems.push(`the live folders disagree: platform_core is ${a.version} (${a.txid}), workflows_and_pipelines is ${b.version} (${b.txid})`);
  }
  if (out.problems.length) { out.state = 'inconsistent'; return out; }
  return { ...out, version: a.version, txid: a.txid || null, payloadSha256: a.payloadSha256 || null };
}

/**
 * sha256 of the payload manifest of a release package unpacked in a version store
 * (`…/.versions/<v>/package`), else null. A clone's root may hold a stale PAYLOAD-MANIFEST.json left by a
 * local `npm pack` or `release:build`, so it is never trusted.
 */
function payloadSha256Of(packageRoot) {
  const parts = path.resolve(packageRoot).split(path.sep);
  if (parts.length < 3 || parts[parts.length - 1] !== 'package' || parts[parts.length - 3] !== '.versions') return null;
  try { return require('crypto').createHash('sha256').update(fs.readFileSync(path.join(packageRoot, 'PAYLOAD-MANIFEST.json'))).digest('hex'); } catch { return null; }
}

/** The bytes of a live marker. */
function markerText({ version, txid = null, payloadSha256 = null }) {
  return `${JSON.stringify({ version, txid, ...(payloadSha256 ? { payloadSha256 } : {}) }, null, 2)}
`;
}

/** Throws unless the markers are consistent; returns the active version (null when there is none). */
function requireConsistent(toolRoot) {
  const a = active(toolRoot);
  if (a.state === 'inconsistent') {
    const err = new Error(`The installed version cannot be determined: ${a.problems.join('; ')}. Run \`agentic-testing doctor --repair\`; no version command runs until it has.`);
    err.code = 'MARKERS_INCONSISTENT';
    throw err;
  }
  return a.version;
}

module.exports = { MARKER, LIVE, active, requireConsistent, payloadSha256Of, markerText };
