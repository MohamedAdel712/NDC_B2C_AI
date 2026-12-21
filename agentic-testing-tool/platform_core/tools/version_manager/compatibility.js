// Compatibility of a target release with this machine and installation (ARCHITECTURE.md §7.1 step 4):
//   - the running Node satisfies the release's requires.node;
//   - the active version is inside the release's compatibility.upgradeFrom (when there is an active one);
//   - a MAJOR change (either direction) needs explicit --allow-major;
//   - no data schema on disk is newer than the release supports (contracts.dataSchemas) — an older tool
//     would refuse the file, so that rollback or downgrade is unsafe (§3.1).
// Pure: every input is passed in. Returns all problems, not the first.

'use strict';

const semver = require('./semver');

/**
 * @param {object} o
 * @param {object} o.manifest        target's PAYLOAD-MANIFEST.json (requires, compatibility, contracts)
 * @param {string|null} o.active     active version (markers), or null
 * @param {string} [o.node]          running Node version (default process.versions.node)
 * @param {boolean} [o.allowMajor]
 * @param {Object<string, number>} [o.onDisk]  data schema versions found on disk, by name
 * @returns {{ok: boolean, problems: string[], major: boolean, direction: 'install'|'upgrade'|'downgrade'|'same'}}
 */
function check({ manifest, active = null, node = process.versions.node, allowMajor = false, onDisk = {} }) {
  const problems = [];
  const target = manifest.version;
  const req = manifest.requires || {};
  if (req.node && !semver.satisfies(node, req.node)) problems.push(`Node ${node} does not satisfy ${target}'s requirement ${req.node}`);

  let direction = 'install';
  let major = false;
  if (active && semver.valid(active)) {
    const c = semver.compare(target, active);
    direction = c > 0 ? 'upgrade' : c < 0 ? 'downgrade' : 'same';
    major = semver.parse(target).major !== semver.parse(active).major;
    const from = manifest.compatibility && manifest.compatibility.upgradeFrom;
    if (direction === 'upgrade' && from && !semver.satisfies(active, from)) problems.push(`${target} cannot be installed over ${active} (it upgrades from ${from})`);
    if (major && !allowMajor) problems.push(`${active} → ${target} changes the MAJOR version; read the release's breaking notes and re-run with --allow-major`);
  }

  const supported = (manifest.contracts && manifest.contracts.dataSchemas) || {};
  for (const [name, v] of Object.entries(onDisk)) {
    // A data file that cannot be read could be of any schema: activating over it is refused.
    if (typeof v === 'string' && v.startsWith('unreadable')) { problems.push(`${v.slice('unreadable: '.length) || name} cannot be read as JSON, so its schema is unknown; fix or restore it, then retry`); continue; }
    if (!Number.isInteger(v)) continue;
    if (!(name in supported)) continue;
    if (v > supported[name]) problems.push(`${name} on disk is schema ${v}; ${target} reads only up to ${supported[name]}`);
  }
  const cfg = manifest.contracts && manifest.contracts.configVersion;
  if (Number.isInteger(onDisk.configVersion) && Number.isInteger(cfg) && onDisk.configVersion > cfg) {
    problems.push(`platform.config.json is configVersion ${onDisk.configVersion}; ${target} reads only up to ${cfg}`);
  }
  return { ok: problems.length === 0, problems, major, direction };
}

module.exports = { check };
