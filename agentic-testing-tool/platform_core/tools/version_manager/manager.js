// Pinned version manager (ARCHITECTURE.md §14). Three things must agree: the launcher stub in the tool folder,
// the pin `.versions/manager.json`, and the pinned release's CLI. This module holds this release's own
// contract, the pin file, the adoption step (launcher first, then pin — §14.7), and the release checks
// R1–R6 (§14.9). R7 (real-filesystem bootstrap acceptance) is scripts/e2e, not here.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const semver = require('./semver');
const store = require('./store');
const launcher = require('./launcher');
const pm = require('./payloadManifest');

/** The manager contract this code implements (written into PAYLOAD-MANIFEST.json from 2.1.0 on). */
const CONTRACT = Object.freeze({
  provides: 1,
  pinWrites: 1,
  stateFormat: { reads: [1], writes: 1 },
  acceptsLaunchers: [0, 1],
  canActivate: '>=2.0.0 <4.0.0',
  launcher: { contract: launcher.CONTRACT, speaks: [1], readsPins: [1] },
});
/** The first release that provides a manager; 2.0.0 never does (§14.3). */
const FIRST_MANAGER = '2.1.0';
/**
 * requires.manager of releases built from this code: the lowest manager that may install them. `-0` admits
 * the 2.1.0 pre-releases, which carry the manager too (an rc must exercise it before the stable release).
 */
const REQUIRES_MANAGER = `>=${FIRST_MANAGER}-0`;

const PIN = 'manager.json';
const PIN_FORMAT = 1;

class ManagerError extends Error {
  constructor(message, code = 'MANAGER_ERROR') { super(message); this.name = 'ManagerError'; this.code = code; }
}

const pinPath = (toolRoot) => path.join(store.storeDir(toolRoot), PIN);
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** True when a release of `version` carries the manager block (from FIRST_MANAGER on, its pre-releases included). */
function providesManager(version) {
  if (!semver.valid(version)) return false;
  const v = semver.parse(version);
  return semver.compare(`${v.major}.${v.minor}.${v.patch}`, FIRST_MANAGER) >= 0;
}

/** Reads the pin. @returns {{state: 'none'|'ok'|'invalid', pin?: object, problem?: string}} */
function readPin(toolRoot) {
  let raw;
  try { raw = fs.readFileSync(pinPath(toolRoot), 'utf8'); } catch (err) { return err.code === 'ENOENT' ? { state: 'none' } : { state: 'invalid', problem: err.code }; }
  let pin;
  try { pin = JSON.parse(raw); } catch (err) { return { state: 'invalid', problem: `not JSON (${err.message})` }; }
  if (!pin || pin.pinFormat !== PIN_FORMAT) return { state: 'invalid', problem: `pin format ${JSON.stringify(pin && pin.pinFormat)} unknown to this manager` };
  if (!semver.valid(pin.version) || !/^[0-9a-f]{64}$/.test(pin.payloadSha256 || '')) return { state: 'invalid', problem: 'pin names no valid version or payload hash' };
  return { state: 'ok', pin };
}

/** Atomic write (temp in the same folder, then one rename); a leftover temp is removed by the next write. */
function writeAtomic(file, text) {
  const dir = path.dirname(file);
  for (const n of fs.readdirSync(dir)) if (n.startsWith(`${path.basename(file)}.tmp-`)) fs.rmSync(path.join(dir, n), { force: true });
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  const fd = fs.openSync(tmp, 'wx');
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

/** Verified stored versions that provide a manager reading `stateFormat` (default: this format). */
function candidates(toolRoot, { stateFormat = CONTRACT.stateFormat.writes } = {}) {
  return store.list(toolRoot).map((v) => v.version).filter((v) => {
    const r = store.verify(toolRoot, v);
    const m = r.ok && r.manifest && r.manifest.manager;
    return Boolean(m && m.provides >= 1 && m.stateFormat && m.stateFormat.reads.includes(stateFormat));
  });
}

/**
 * Adopts stored version `version` as the manager (§14.7 step 5): writes the launcher stub, THEN the pin.
 * The pin rename is the commit point; a crash before it leaves the previous pin (or none) in force.
 * Rule 1: the pin only moves forward — an older or equal version is a no-op unless `force` (repair).
 */
function adopt(toolRoot, version, { reason, now = new Date(), force = false } = {}) {
  const v = store.verify(toolRoot, version);
  if (!v.ok) throw new ManagerError(`${version} cannot become the manager: ${v.problems.join('; ')}`, 'STORE_DAMAGED');
  const m = v.manifest.manager;
  if (!m || !(m.provides >= 1)) throw new ManagerError(`${version} provides no version manager.`, 'NO_MANAGER');
  if (!m.stateFormat.reads.includes(CONTRACT.stateFormat.writes)) throw new ManagerError(`${version}'s manager cannot read state format ${CONTRACT.stateFormat.writes} (rule 5).`, 'STATE_FORMAT');
  const cur = readPin(toolRoot);
  if (!force && cur.state === 'ok' && semver.compare(version, cur.pin.version) <= 0) return { adopted: false, pin: cur.pin };
  const pkgManifest = fs.readFileSync(path.join(store.storeDir(toolRoot), version, 'package', pm.FILENAME));
  writeAtomic(path.join(toolRoot, launcher.FILE), launcher.source());
  const pin = { pinFormat: PIN_FORMAT, version, payloadSha256: sha256(pkgManifest), pinnedAt: now.toISOString(), reason: reason || 'activation' };
  writeAtomic(pinPath(toolRoot), `${JSON.stringify(pin, null, 2)}\n`);
  return { adopted: true, pin };
}

// ---- release checks R1–R6 (§14.9) ------------------------------------------------------------------

/**
 * Problems with a release's manager contract against the published history (empty when it passes).
 * @param {object} manifest   the release's PAYLOAD-MANIFEST.json
 * @param {object[]} history  contracts-history.json entries: { version, manager }, oldest first
 */
function releaseChecks(manifest, history = []) {
  const p = [];
  const m = manifest.manager;
  if (!providesManager(manifest.version)) {
    if (m) p.push(`R0: ${manifest.version} is below ${FIRST_MANAGER} and must not declare a manager`);
    return p;
  }
  if (!m) return [`R0: ${manifest.version} must declare its manager contract (manager block missing)`];
  const L = m.launcher || {};
  const prev = history.length ? history[history.length - 1].manager : null;
  const has = (arr, x) => Array.isArray(arr) && arr.includes(x);
  // R1
  if (!has(L.speaks, 1) || !has(L.speaks, L.contract)) p.push('R1: launcher.speaks must contain 1 and launcher.contract');
  // R2
  for (const w of new Set([...history.map((h) => h.manager.pinWrites), m.pinWrites])) if (!has(L.readsPins, w)) p.push(`R2: launcher.readsPins lacks pin format ${w}`);
  // R3
  if (!has(m.acceptsLaunchers, 0)) p.push('R3: acceptsLaunchers must contain 0 (direct start)');
  for (let c = 1; c <= (L.contract || 0); c += 1) if (!has(m.acceptsLaunchers, c)) p.push(`R3: acceptsLaunchers lacks launcher contract ${c}`);
  // R4
  if (prev && m.pinWrites < prev.pinWrites) p.push(`R4: pinWrites ${m.pinWrites} is below the previous release's ${prev.pinWrites}`);
  if (!has(L.readsPins, m.pinWrites)) p.push('R4: the release\'s own launcher must read its own pin format');
  // R5
  const sf = m.stateFormat || {};
  if (!has(sf.reads, sf.writes)) p.push('R5: stateFormat.reads must contain stateFormat.writes');
  if (prev) {
    if (!has(sf.reads, prev.stateFormat.writes)) p.push(`R5: stateFormat.reads must contain the previous release's writes (${prev.stateFormat.writes})`);
    const prevVersion = history[history.length - 1].version;
    if (sf.writes > prev.stateFormat.writes && semver.parse(manifest.version).major <= semver.parse(prevVersion).major) p.push('R5: a new stateFormat.writes needs a new MAJOR version');
  }
  // R6
  const req = manifest.requires && manifest.requires.manager;
  if (!req || !semver.satisfies(manifest.version, req)) p.push(`R6: requires.manager ${JSON.stringify(req)} must be satisfied by ${manifest.version} itself`);
  if (!m.canActivate || !semver.satisfies(manifest.version, m.canActivate) || !semver.satisfies('2.0.0', m.canActivate)) p.push(`R6: canActivate ${JSON.stringify(m.canActivate)} must contain ${manifest.version} and 2.0.0`);
  return p;
}

module.exports = { CONTRACT, FIRST_MANAGER, REQUIRES_MANAGER, PIN, PIN_FORMAT, ManagerError, pinPath, providesManager, readPin, writeAtomic, candidates, adopt, releaseChecks };
