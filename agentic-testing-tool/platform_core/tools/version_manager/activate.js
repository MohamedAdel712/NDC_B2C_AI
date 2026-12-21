// Activation from a release (IMPLEMENTATION-PLAN.md Phase 5): `init --from <tgz>` / `upgrade --from <tgz>`.
//
// This module prepares; it does not swap. It stores and verifies the release (store.js), checks
// compatibility against the live installation, and returns the stored package as the `packageRoot` the
// existing installer plans from. The swap itself is Phase 4's journalled transaction (init/txn) — one swap
// implementation, already crash-tested at every boundary — so the live folders are never touched before a
// verified copy is staged, and recovery is `doctor --repair` as before (ARCHITECTURE.md §7.4 superseded by
// PHASE4-DESIGN.md).
//
// A dry run extracts into a scratch store outside the tool folder and changes nothing in it.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const store = require('./store');
const markers = require('./markers');
const { check } = require('./compatibility');
const state = require('./state');

class ActivationError extends Error {
  constructor(message, code = 'ACTIVATION_REFUSED') { super(message); this.name = 'ActivationError'; this.code = code; }
}

// The persistent data files that carry a schema version, by the contract name a release declares
// (scripts/release/lib.js contractsFor), at exactly the places the tools write them under the data root
// (segments: a literal name, '*' for one folder, '**' for up to three folders). The value is the field that
// holds the version; a file without it is version 1 (written before versions were recorded). The shared
// Automation Root identity and this machine's local state share one schema (automationSharedIdentity.js SCHEMA).
const SCHEMA_FILES = [
  ['modules.json', ['modules', 'modules.json'], 'schemaVersion'],
  ['automation_state.json', ['modules', '*', 'automation', '.module_automation_state.json'], 'schemaVersion'],
  ['automation_state.json', ['modules', '*', 'features', '*', 'automation', '.module_automation_state.json'], 'schemaVersion'],
  ['active_run.json', ['runs', 'current_active_run.json'], 'schemaVersion'],
  ['run_state', ['runs', '*', 'metadata', 'run.json'], 'stateSchemaVersion'],
  ['run_lineage', ['runs', '*', 'metadata', 'lineage.json'], 'schemaVersion'],
  ['automation_identity.json', ['automation_identity.json'], 'schemaVersion'],
  ['automation_identity.json', ['.local', 'automation_root.local.json'], 'schemaVersion'],
];

/**
 * The data root of an installation, resolved as platform_paths does (AGENTIC_TESTING_DATA_ROOT, then the local
 * and the shared config's dataRoot, then platform_core_data), without its caller guard: read-only use here.
 */
function dataRootOf(toolRoot, env = process.env) {
  const rj = (f) => { try { return JSON.parse(stripBom(fs.readFileSync(f, 'utf8'))); } catch { return null; } };
  const base = env.AGENTIC_TESTING_CONFIG ? path.resolve(env.AGENTIC_TESTING_CONFIG) : path.join(toolRoot, 'platform.config.json');
  const cfg = rj(base) || {};
  const local = rj(path.join(path.dirname(base), 'platform.config.local.json')) || {};
  const raw = [env.AGENTIC_TESTING_DATA_ROOT, local.dataRoot, cfg.dataRoot].find((v) => typeof v === 'string' && v) || 'platform_core_data';
  return path.resolve(toolRoot, raw);
}

const stripBom = (t) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

/** Files under `root` that match a SCHEMA_FILES pattern. */
function matching(root, segs) {
  const out = [];
  const step = (dir, i) => {
    if (i === segs.length) return;
    const seg = segs[i];
    const last = i === segs.length - 1;
    if (seg === '**') { // zero to three folders
      step(dir, i + 1);
      const deeper = (d, n) => { if (n === 0) return; for (const e of dirs(d)) { step(path.join(d, e), i + 1); deeper(path.join(d, e), n - 1); } };
      deeper(dir, 3);
      return;
    }
    if (seg === '*') { for (const e of dirs(dir)) step(path.join(dir, e), i + 1); return; }
    const f = path.join(dir, seg);
    if (last) { try { if (fs.lstatSync(f).isFile()) out.push(f); } catch { /* absent */ } } else step(f, i + 1);
  };
  const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && !['node_modules', '.git'].includes(e.name)).map((e) => e.name); } catch { return []; } };
  step(root, 0);
  return [...new Set(out)];
}

/**
 * Data schema versions on disk that a target release must be able to read: the highest version of each
 * persistent data file (SCHEMA_FILES) under the installation's data root, and the config's configVersion. A
 * file that cannot be read as JSON is reported as 'unreadable: <path>', which blocks an activation
 * (compatibility.check) unless the caller accepts it (--allow-unreadable-data).
 */
function schemasOnDisk(toolRoot, { env = process.env } = {}) {
  const out = {};
  const readJson = (f) => { try { return JSON.parse(stripBom(fs.readFileSync(f, 'utf8'))); } catch (err) { return err.code === 'ENOENT' ? null : undefined; } };
  const rel = (f) => path.relative(toolRoot, f).split(path.sep).join('/');
  const cfg = readJson(path.join(toolRoot, 'platform.config.json'));
  if (cfg === undefined) out.configVersion = 'unreadable: platform.config.json';
  else if (cfg && Number.isInteger(cfg.configVersion)) out.configVersion = cfg.configVersion;
  const note = (contract, v) => {
    if (String(out[contract]).startsWith('unreadable')) return;
    if (String(v).startsWith('unreadable') || !Number.isInteger(out[contract]) || v > out[contract]) out[contract] = v;
  };
  const root = dataRootOf(toolRoot, env);
  for (const [contract, segs, field] of SCHEMA_FILES) {
    for (const f of matching(root, segs)) {
      const j = readJson(f);
      if (j === undefined || (j !== null && (typeof j !== 'object' || Array.isArray(j)))) note(contract, `unreadable: ${rel(f)}`);
      else if (j) note(contract, Number.isInteger(j[field]) ? j[field] : 1);
    }
  }
  return out;
}

/**
 * @param {object} o
 * @param {string} o.toolRoot
 * @param {string} [o.tarball]          with release.json and SHA256SUMS beside it
 * @param {string} [o.stored]           or: a version already in the store (rollback, re-activation)
 * @param {boolean} [o.dryRun]
 * @param {boolean} [o.allowMajor]
 * @returns {{packageRoot: string, version: string, from: string|null, direction: string, cleanup: Function}}
 */
function prepare({ toolRoot, tarball, stored = null, dryRun = false, allowMajor = false, node, origin = null, heldLock = null, allowUnreadableData = false } = {}) {
  if (!stored && (!tarball || !fs.existsSync(tarball))) throw new ActivationError(`--from: ${tarball} does not exist.`, 'INVALID_ARGUMENT');
  const installed = fs.existsSync(toolRoot);
  const from = installed ? markers.requireConsistent(toolRoot) : null;
  // A legacy snapshot is active (rolled back to): its gates use the release it was based on (§6.4).
  const base = from && from.startsWith('legacy-') ? baseOf(toolRoot, from) : from;
  // Without its base release the MAJOR gate and upgradeFrom cannot be judged: refuse rather than skip them.
  if (from && from.startsWith('legacy-') && !base) throw new ActivationError(`The active ${from} cannot be read from the version store, so the compatibility of a change from it cannot be checked; run \`agentic-testing doctor\`. Nothing was changed.`, 'STORE_DAMAGED');
  // Data schemas on disk; an unreadable data file blocks unless the caller accepted it (then it is a warning).
  const warnings = [];
  const onDiskOf = () => {
    const d = schemasOnDisk(toolRoot);
    if (!allowUnreadableData) return d;
    for (const [k, v] of Object.entries(d)) if (typeof v === 'string' && v.startsWith('unreadable')) { warnings.push(`${v.slice('unreadable: '.length)} cannot be read as JSON; accepted with --allow-unreadable-data (the target release may refuse it when it reads it)`); delete d[k]; }
    return d;
  };
  if (installed) {
    const st = state.read(toolRoot);
    if (st.problems.length) throw new ActivationError(`.version-state.json is unreadable (${st.problems.join('; ')}); run \`agentic-testing doctor\`.`, 'STATE_INVALID');
  }

  if (stored) {
    // A stored version is re-verified before it is used (§4.5); nothing is added or extracted.
    if (!store.isVersionName(stored)) throw new ActivationError(`Not a stored version name: ${JSON.stringify(stored)}`, 'INVALID_ARGUMENT');
    const v = store.verify(toolRoot, stored);
    if (!v.ok) throw new ActivationError(`${stored} cannot be activated: ${v.problems.join('; ')}`, v.problems.some((x) => /not in the store/.test(x)) ? 'NOT_FOUND' : 'STORE_DAMAGED');
    // A legacy snapshot (§6.4) is named legacy-<date>; its manifest version is the release it was based on.
    coveredByPin(toolRoot, v.manifest.version);
    const mp = managerProblems(toolRoot, v.manifest, v.manifest.version);
    if (mp.length) throw new ActivationError(mp.join('\n  - '), 'OUTSIDE_MANAGER_RANGE');
    const c = check({ manifest: v.manifest, active: base, allowMajor, onDisk: onDiskOf(), ...(node ? { node } : {}) });
    if (!c.ok) throw new ActivationError(`${stored} cannot be activated here:\n  - ${c.problems.join('\n  - ')}`, 'INCOMPATIBLE');
    return { packageRoot: path.join(store.storeDir(toolRoot), stored, 'package'), version: stored, from, direction: c.direction, cleanup: () => {}, origin: storedOrigin(toolRoot, stored), warnings };
  }

  // Dry run: a scratch store, so nothing in the tool folder changes.
  const scratch = dryRun ? fs.mkdtempSync(path.join(os.tmpdir(), 'atp-dryrun-')) : null;
  const root = scratch || toolRoot;
  const cleanup = () => { if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); };
  // Adding to an installation's store (and removing a refused addition) runs under the operation lock, so a
  // concurrent prune, update or extraction never removes another's in-progress copy. The CLI passes the lock it
  // holds for the whole activation (heldLock); a caller without one gets a lock for the addition only.
  const opl = require('../platform_paths/operationLock');
  const lock = installed && !scratch && !heldLock ? opl.acquire(toolRoot, { kind: 'maintenance', label: 'add release to the version store' }) : null;
  // A store (or tool folder) this call creates is removed again if the release is refused.
  const hadTool = fs.existsSync(toolRoot);
  const hadStore = fs.existsSync(store.storeDir(toolRoot));
  try {
    const { version, added, warning: protectWarning } = store.add(root, tarball, { origin });
    if (protectWarning) warnings.push(protectWarning);
    const v = store.verify(root, version);
    if (!v.ok) throw new ActivationError(`The stored ${version} fails verification: ${v.problems.join('; ')}`, 'STORE_DAMAGED');
    const c = check({ manifest: v.manifest, active: base, allowMajor, onDisk: installed ? onDiskOf() : {}, ...(node ? { node } : {}) });
    try { if (installed) coveredByPin(toolRoot, version); } catch (err) { c.ok = false; c.problems.push(err.message); }
    const mp = managerProblems(root, v.manifest, version);
    if (mp.length) { c.ok = false; c.problems.push(...mp); }
    if (!c.ok) {
      // A release refused here leaves the store as it was: a version this call added is removed again.
      if (added && !scratch) store.remove(root, version);
      throw new ActivationError(`${version} cannot be activated here:\n  - ${c.problems.join('\n  - ')}`, 'INCOMPATIBLE');
    }
    return { packageRoot: path.join(store.storeDir(root), version, 'package'), version, from, direction: c.direction, cleanup, added: Boolean(added && !scratch), origin: added ? origin : storedOrigin(root, version), warnings };
  } catch (err) {
    cleanup();
    if (!scratch && !hadStore) fs.rmSync(hadTool ? store.storeDir(toolRoot) : toolRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw err;
  } finally {
    if (lock) lock.release();
  }
}

/** The release a legacy snapshot was based on (its manifest version), or null when the snapshot is unreadable. */
function baseOf(toolRoot, snapshot) {
  const v = store.verify(toolRoot, snapshot);
  return v.manifest && require('./semver').valid(v.manifest.version) ? v.manifest.version : null;
}

/** How a stored version came in: 'attested' (GitHub build attestation verified), 'registered' (digest in release-digests.json), 'unattested' (an earlier manager), 'local' (--from), or null (unrecorded). */
function storedOrigin(root, version) {
  try { return JSON.parse(fs.readFileSync(path.join(store.storeDir(root), version, store.VERIFIED), 'utf8')).origin || null; } catch { return null; }
}

/**
 * §14.4 rule 4: the pinned manager must cover the target (its canActivate). Without a pin (an installation
 * never managed) there is nothing to check.
 */
function coveredByPin(toolRoot, version) {
  const manager = require('./manager');
  const pin = manager.readPin(toolRoot);
  if (pin.state !== 'ok') return;
  const v = store.verify(toolRoot, pin.pin.version);
  const range = v.ok && v.manifest.manager && v.manifest.manager.canActivate;
  if (range && !require('./semver').satisfies(version, range)) {
    throw new ActivationError(`The pinned version manager ${pin.pin.version} cannot activate ${version} (it covers ${range}).`, 'OUTSIDE_MANAGER_RANGE');
  }
}

/**
 * §14.4 rule 3 and the running code's own contract. The code doing this activation must cover the target
 * (its canActivate), whether or not the installation has a pin. When that code is itself a stored version
 * of this installation (the pinned manager, started by the launcher), it must also satisfy the target's
 * requires.manager; otherwise the target's own CLI, which satisfies it by R6, must do the activation and
 * re-pins afterwards. A clone is not a stored version; canActivate alone bounds it.
 */
function managerProblems(root, manifest, version, { self = runningStoreVersion(root) } = {}) {
  const semver = require('./semver');
  const own = require('./manager').CONTRACT.canActivate;
  const out = [];
  if (!semver.satisfies(version, own)) out.push(`This version manager cannot activate ${version} (it covers ${own}); use the release's own CLI.`);
  const req = manifest.requires && manifest.requires.manager;
  if (req && self && !semver.satisfies(self, req)) {
    out.push(`${version} needs version manager ${req}; the running manager is ${self}. Run the release's own CLI instead: node "${path.join(store.storeDir(root), version, 'package', 'bin', 'agentic-testing.js')}" <the same command>`);
  }
  return out;
}

/** The stored version this code runs from in `root`'s store, or null (a clone, or another installation). */
function runningStoreVersion(root) {
  const rel = path.relative(store.storeDir(root), path.resolve(__dirname, '..', '..', '..')).split(path.sep);
  return rel.length === 2 && rel[1] === 'package' && !rel[0].startsWith('..') && rel[0] !== '' ? rel[0] : null;
}

/**
 * Disagreeing live markers with no open transaction (a hand-restored or partly copied folder): each live
 * folder is compared with the stored releases. When both hold exactly one release, both markers name it.
 * Otherwise the installation is mixed or unknown code: both markers are rewritten to agree without a payload
 * hash, so it counts as unverified — version commands work again, and the next update keeps the current
 * code as legacy-<date> and installs a complete release. Runs under the operation lock (doctor --repair).
 * @returns {string[]} what was done
 */
function repairMarkers(toolRoot, { now = new Date() } = {}) {
  const a = markers.active(toolRoot);
  if (a.state !== 'inconsistent') return [];
  const legacy = require('./legacy');
  const pm = require('./payloadManifest');
  const crypto = require('crypto');
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const skip = legacy.rebuilt(toolRoot);
  // Every stored release whose files under `d` equal the live folder (releases can share a folder's content).
  const matchesOf = (d) => {
    const live = new Map();
    try { for (const rel of pm.listFiles(path.join(toolRoot, d))) { const r = `${d}/${rel}`; if (!skip.has(r)) live.set(r, sha(fs.readFileSync(path.join(toolRoot, d, ...rel.split('/'))))); } } catch { return []; }
    return store.list(toolRoot).map((x) => x.version).filter((version) => {
      const v = store.verify(toolRoot, version);
      if (!v.ok) return false;
      const files = v.manifest.files.filter((f) => f.path.startsWith(`${d}/`) && !skip.has(f.path));
      return files.length === live.size && files.every((f) => live.get(f.path) === f.sha256);
    });
  };
  // Among equal candidates, the version a marker already names wins (platform_core's first), then the newest.
  let named = [];
  for (const d of markers.LIVE) { try { named.push(JSON.parse(fs.readFileSync(path.join(toolRoot, d, markers.MARKER), 'utf8')).version); } catch { /* missing */ } }
  named = named.filter((v) => typeof v === 'string');
  const pick = (list) => named.find((v) => list.includes(v)) || list[0] || null;
  const all = markers.LIVE.map(matchesOf);
  const both = all[0].filter((v) => all[1].includes(v));
  const found = both.length ? [pick(both), pick(both)] : all.map(pick);
  const txid = `repair-${now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;
  const same = found[0] && found.every((v) => v === found[0]);
  const payloadSha256 = same ? sha(fs.readFileSync(path.join(store.storeDir(toolRoot), found[0], 'package', pm.FILENAME))) : null;
  const version = same ? found[0] : (found[0] || 'unknown');
  const text = markers.markerText({ version, txid, payloadSha256 });
  const { writeAtomic } = require('./manager');
  for (const d of markers.LIVE) writeAtomic(path.join(toolRoot, d, markers.MARKER), text);
  return [same
    ? `Version markers: they disagreed (${a.problems.join('; ')}); both live folders hold release ${version}, so both markers now name it.`
    : `Version markers: they disagreed (${a.problems.join('; ')}); the live folders hold ${markers.LIVE.map((d, i) => `${d}: ${found[i] || 'no stored release'}`).join(', ')}. Both markers now say ${version} (not a verified release). Run \`update <v>\`: it keeps the current code as legacy-<date> and installs a complete release.`];
}

/**
 * After a crash between an activation's commit and its bookkeeping (record, then adopt), the live markers
 * are right and the history or the pin may be behind. `doctor --repair` calls this under the operation lock:
 *   - the last history entry does not end at the active version → a `reconcile` entry from it, so that
 *     `previous` is the version that was live before;
 *   - the last entry is a completed update/activation to the active version and that release provides a
 *     newer manager than the pin → adopt it (rule 1). A rollback, or an unknown kind, never moves the pin.
 * @returns {string[]} what was done
 */
function reconcile(toolRoot, { now = new Date() } = {}) {
  const out = [];
  const a = markers.active(toolRoot);
  if (a.state !== 'ok' || !a.version) return out;
  const st = state.read(toolRoot);
  if (st.problems.length) return out;
  const last = st.history[st.history.length - 1] || null;
  if (!last && !a.payloadSha256) return out; // installed from a clone: no release activation to finish
  if (!last || last.to !== a.version) {
    state.append(toolRoot, { kind: 'reconcile', from: last ? last.to : null, to: a.version, txid: a.txid, at: now.toISOString() });
    out.push(`Version history: the active ${a.version} was not recorded (an interrupted operation); recorded it${last ? `, previous is ${last.to}` : ''}.`);
    return out;
  }
  const mgr = require('./manager');
  if (!['rollback', 'reconcile', 'store-repair'].includes(last.kind) && mgr.providesManager(a.version) && store.verify(toolRoot, a.version).ok) {
    const r = mgr.adopt(toolRoot, a.version, { reason: 'doctor --repair (interrupted activation)', now });
    if (r.adopted) out.push(`Version manager: the pin was behind the active release ${a.version} (an activation recorded without its pin move); pinned ${a.version}.`);
  }
  return out;
}

/**
 * Removes store folders that were never completed (no .verified), unless active, pinned or previous: those
 * are damage to report, not leftovers. Runs under the operation lock (doctor --repair).
 * @returns {string[]} what was done
 */
function clearIncomplete(toolRoot) {
  const out = [];
  const a = markers.active(toolRoot);
  const pin = require('./manager').readPin(toolRoot);
  const protect = [a.version, pin.state === 'ok' ? pin.pin.version : null, state.read(toolRoot).previous].filter(Boolean);
  for (const { version } of store.list(toolRoot)) {
    if (!store.incomplete(toolRoot, version) || protect.includes(version)) continue;
    store.remove(toolRoot, version);
    out.push(`Version store: removed the incomplete ${version} (an interrupted addition); add the release again to use it.`);
  }
  return out;
}

/** Records a completed activation in .version-state.json (history only; the markers say what is active). */
function record(toolRoot, { from, to, txid, now = new Date(), kind = 'activate' }) {
  return state.append(toolRoot, { kind, from, to, txid, at: now.toISOString() });
}

module.exports = { ActivationError, prepare, record, reconcile, repairMarkers, clearIncomplete, schemasOnDisk, managerProblems };
