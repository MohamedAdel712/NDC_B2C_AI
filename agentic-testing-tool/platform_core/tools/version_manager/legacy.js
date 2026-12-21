// Pre-versioning and unverified installations (ARCHITECTURE.md §6.4). An installation made before this
// system has no live version markers; one made from a git clone has markers without a payload hash (its
// code is not a release, whatever package.json says). The first activation of a release over either adopts it:
//   1. hash the live platform_core/ and workflows_and_pipelines/ and compare them with every stored
//      release; a match names that version;
//   2. with no match, snapshot the live copy (and the installed Skills) into `.versions/legacy-<date>/`,
//      so that `rollback` can return to it;
//   3. the activation then continues as a normal update, with the adopted version as "from".
//
// Files the install transaction rebuilds in every new tree are left out of the snapshot: the live version
// marker, the promotion ledger, its permanent fence, `.promotions/`, the shipped-knowledge manifest and
// every applied promoted file (init/txn/swap.js carries those from the live tree on each activation).
//
// A snapshot is written into `.versions/.incoming/` and renamed into place in one step, so a crash leaves
// either no snapshot or a complete one; a leftover is removed by the next extraction.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const store = require('./store');
const pm = require('./payloadManifest');
const semver = require('./semver');
const markers = require('./markers');
const ex = require('./extract');

const NAME = 'agentic-ai-testing-platform';
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** Paths (relative to the tool folder, POSIX) that the transaction rebuilds and a snapshot never holds. */
function rebuilt(toolRoot) {
  const kp = require('../run_manager/knowledgePromotion');
  const k = 'platform_core/knowledge';
  const out = new Set(markers.LIVE.map((d) => `${d}/${markers.MARKER}`));
  for (const n of ['PROMOTION_LEDGER.json', 'PROMOTION_LEDGER.json.lock', kp.SHIPPED_MANIFEST]) out.add(`${k}/${n}`);
  let ledger = { entries: [] };
  try { ledger = JSON.parse(fs.readFileSync(path.join(toolRoot, k, 'PROMOTION_LEDGER.json'), 'utf8')); } catch { /* none */ }
  for (const e of (ledger.entries || []).filter((x) => x && x.status === 'applied')) out.add(`${k}/${kp.effectiveTarget(e)}`);
  return { has: (rel) => out.has(rel) || rel.startsWith(`${k}/.promotions/`) };
}

/** The live tool code: relative path → absolute source, without the rebuilt files. */
function liveFiles(toolRoot) {
  const skip = rebuilt(toolRoot);
  const out = new Map();
  for (const d of markers.LIVE) {
    const root = path.join(toolRoot, d);
    for (const rel of pm.listFiles(root)) {
      const r = `${d}/${rel}`;
      if (!skip.has(r)) out.set(r, path.join(root, ...rel.split('/')));
    }
  }
  return out;
}

/** A stored, verified version whose tool code equals the live tool code, or null. */
function matchStored(toolRoot, live) {
  const want = new Map([...live].map(([rel, abs]) => [rel, sha256(fs.readFileSync(abs))]));
  for (const { version } of store.list(toolRoot)) {
    const v = store.verify(toolRoot, version);
    if (!v.ok) continue;
    const skip = rebuilt(toolRoot);
    const files = v.manifest.files.filter((f) => markers.LIVE.some((d) => f.path.startsWith(`${d}/`)) && !skip.has(f.path));
    if (files.length === want.size && files.every((f) => want.get(f.path) === f.sha256)) return version;
  }
  return null;
}

/** A free `legacy-<YYYYMMDD>[-n]` name. */
function freeName(toolRoot, now) {
  const base = `legacy-${now.toISOString().slice(0, 10).replace(/-/g, '')}`;
  let name = base;
  for (let n = 2; fs.existsSync(path.join(store.storeDir(toolRoot), name)); n += 1) name = `${base}-${n}`;
  return name;
}

/**
 * Adopts a pre-versioning installation (no live markers) before its first activation.
 * @param {object} o
 * @param {string} o.toolRoot
 * @param {string} o.targetRoot     the project, for the installed Skills
 * @param {Object<string,number>} o.onDisk   data schema versions on disk (activate.schemasOnDisk)
 * @param {Date} [o.now]
 * @returns {{version: string, created: boolean}|null}  null when there is nothing to adopt
 */
function adopt({ toolRoot, targetRoot, onDisk = {}, now = new Date() }) {
  if (!markers.LIVE.every((d) => fs.existsSync(path.join(toolRoot, d)))) return null;
  // A release install (markers with a payload hash) is already in the store; inconsistent markers are
  // refused earlier (requireConsistent).
  const act = markers.active(toolRoot);
  if (act.state === 'inconsistent' || (act.state === 'ok' && act.payloadSha256)) return null;
  const live = liveFiles(toolRoot);
  const matched = matchStored(toolRoot, live);
  if (matched) return { version: matched, created: false };

  // The Skills the platform installed into the project travel with the code they belong to.
  const { SKILL_NAMES } = require('../init/plan');
  for (const n of SKILL_NAMES) {
    const abs = path.join(targetRoot, '.claude', 'skills', n, 'SKILL.md');
    if (fs.existsSync(abs)) live.set(`.claude/skills/${n}/SKILL.md`, abs);
  }

  let basedOn = '2.0.0';
  try {
    const v = JSON.parse(fs.readFileSync(path.join(toolRoot, '.install_manifest.json'), 'utf8')).version;
    if (semver.valid(v)) basedOn = v;
  } catch { /* an installation without a readable manifest is treated as 2.0.0, the last unversioned release */ }

  const name = freeName(toolRoot, now);
  const incoming = path.join(store.storeDir(toolRoot), ex.INCOMING);
  fs.mkdirSync(incoming, { recursive: true });
  const tmp = path.join(incoming, `${name}-${crypto.randomBytes(4).toString('hex')}`);
  const pkg = path.join(tmp, 'package');
  try {
    for (const [rel, abs] of live) {
      const dst = path.join(pkg, ...rel.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(abs, dst, fs.constants.COPYFILE_EXCL);
    }
    const manifest = pm.build({
      root: pkg,
      files: [...live.keys()],
      meta: {
        name: NAME,
        version: basedOn,
        legacy: { snapshotAt: now.toISOString(), basedOn },
        // Describes the snapshot (old code that ran on Node 18.17), not the support policy (D12: Node 22 or newer).
        requires: { node: '>=18.17.0' },
        compatibility: { upgradeFrom: `>=${basedOn}`, migrations: [] },
        // The snapshot reads exactly the data schemas that were on disk when it was taken (§3.1).
        contracts: { configVersion: Number.isInteger(onDisk.configVersion) ? onDisk.configVersion : 1, dataSchemas: Object.fromEntries(Object.entries(onDisk).filter(([k, v]) => k !== 'configVersion' && Number.isInteger(v))) },
      },
    });
    const mfBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    fs.writeFileSync(path.join(pkg, pm.FILENAME), mfBytes, { flag: 'wx' });
    fs.writeFileSync(path.join(tmp, store.VERIFIED), `${JSON.stringify({ payloadSha256: sha256(mfBytes), verifiedAt: now.toISOString() }, null, 2)}\n`, { flag: 'wx' });
    store.protectFiles(tmp); // W2a: read-only before it becomes visible; a failure is not fatal (doctor detects edits)
    fs.renameSync(tmp, path.join(store.storeDir(toolRoot), name));
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw err;
  }
  const v = store.verify(toolRoot, name);
  if (!v.ok) throw new Error(`The snapshot ${name} fails verification: ${v.problems.join('; ')}`);
  return { version: name, created: true };
}

module.exports = { adopt, liveFiles, matchStored, rebuilt };
