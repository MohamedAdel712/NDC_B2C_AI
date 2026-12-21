// Phase 4 upgrade transaction (Revision 11.2.x). One engine for install-over-existing and upgrade.
//
//   T0 owner + HALT slot · T1 baselines, legacy fence LF1, S0 · T2 sealed staging in X/new-<epoch>
//   T3 preserved foreign files · T4 move out to X/old · T5 move in · T6 full verification + DECISION
//   T7a–T7i host/data/config/skills/fragments/git/manifest (roll-forward only) · T8 verify · T9 release
//
// Nothing that was ever live is deleted. Before a durable DECISION=commit, any failure aborts and moves
// the old trees back; after it, the engine only rolls forward, and a failed verification ends in
// `committed-verify-failed` (reconcile-required), never in an automatic reverse.

'use strict';

const realFs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync: realExecFileSync } = require('child_process');

const { TxnError } = require('./errors');
const { makeFsOps } = require('./fsops');
const { makeOwner } = require('./owner');
const { makeIdentity } = require('./identity');
const { checkPlatform } = require('./platform');
const { seal, unseal } = require('./journal');
const legacy = require('./legacy');
const { getTemplate, CREDENTIALS_GITIGNORE } = require('../templates');

const UPGRADE_DIR = '.upgrade';
const MARKER = '.platform-version.json';
const TERMINAL = new Set(['released', 'rolled-back']);

const toPosix = (p) => p.split(path.sep).join('/');

function makeContext(deps = {}) {
  const fs = deps.fs || realFs;
  // testMode (Node test runner only) skips the volume classification and process scan, which need
  // external Windows tools. Filesystem operations always use the real platform semantics on Windows.
  const testMode = Boolean(process.env.NODE_TEST_CONTEXT) && deps.testPlatform === true;
  const platform = process.platform === 'win32' ? 'win32' : (testMode ? 'test' : process.platform);
  const ops = makeFsOps({ fs, platform, testDirSync: testMode ? () => {} : null });
  return {
    fs,
    ops,
    testMode,
    identity: deps.identity || makeIdentity({ fs }),
    processScan: deps.processScan || null,
    hooks: deps.hooks || {},
    now: deps.now || new Date(),
    execFileSync: deps.execFileSync || realExecFileSync,
    version: deps.version || null,
  };
}

// ---- path policy (11.2.4 addendum §2) ----------------------------------------------------------
function checkChain(ops, anchor, target) {
  const rel = path.relative(anchor, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new TxnError(`${target} is outside ${anchor}.`, 'PATH_REFUSED');
  const parts = rel ? rel.split(path.sep) : [];
  const chain = [];
  let cur = anchor;
  const a = ops.lstatId(anchor);
  if (!a || a.type !== 'dir') throw new TxnError(`${anchor} is not a plain directory.`, 'PATH_REFUSED');
  chain.push({ p: anchor, ...a });
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    const id = ops.lstatId(cur);
    const last = i === parts.length - 1;
    if (!id) { chain.push({ p: cur, type: 'absent' }); break; }
    if (id.type === 'dir' || (last && id.type === 'file')) { chain.push({ p: cur, ...id }); continue; }
    throw new TxnError(`${cur} is a ${id.type}; symlinks, junctions and special files are refused in transaction paths.`, 'PATH_REFUSED');
  }
  return chain;
}
function sameChain(ops, anchor, target, recorded) {
  const now = checkChain(ops, anchor, target);
  return now.length === recorded.length && now.every((c, i) => c.type === recorded[i].type && (c.type === 'absent' || (c.dev === recorded[i].dev && c.ino === recorded[i].ino)));
}

// ---- helpers --------------------------------------------------------------------------------------
function openTransactions(ctx, toolRoot) {
  const up = path.join(toolRoot, UPGRADE_DIR);
  let names = [];
  try { names = ctx.fs.readdirSync(up); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  return names.filter((n) => /^tx-/.test(n)).filter((n) => {
    const X = path.join(up, n);
    const o = makeOwner({ ops: ctx.ops, X, txid: n, identity: ctx.identity });
    const recs = o.journal.load();
    return !recs.some((r) => TERMINAL.has(r.type));
  });
}

function decisionPath(X) { return path.join(X, 'DECISION'); }
function readDecision(ctx, X) {
  const p = decisionPath(X);
  const id = ctx.ops.lstatId(p);
  if (!id) return null;
  if (id.type !== 'file') throw new TxnError('DECISION is not a regular file.', 'BLOCKED');
  return unseal(ctx.ops, ctx.fs.readFileSync(p), 'DECISION');
}

/** TK-1: the exclusive DECISION link. Returns whichever decision won. */
function decide(ctx, owner, X, txid, body) {
  owner.ck();
  try {
    ctx.ops.publish(owner.tmpDir, decisionPath(X), seal(ctx.ops, { txid, epoch: owner.epoch, ...body }));
  } catch (err) { if (err.code !== 'EEXIST') throw err; }
  const d = readDecision(ctx, X);
  owner.append('decision-ok', { decision: d.decision, decisionSha: d.sha, decisionId: ctx.ops.lstatId(decisionPath(X)) });
  return d;
}

/** Publishes `buf` at a live path through a private temp file and a class-B link (never replaces). */
function publishLive(ctx, owner, target, buf, label) {
  const tmp = path.join(owner.tmpDir, `pub.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const id = ctx.ops.createExcl(tmp, buf);
  try {
    owner.exec({ kind: 'link', src: tmp, dst: target, srcId: id, srcType: 'file', regenerable: true }, label);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    ctx.ops.unlinkOwnTemp(tmp, id);
    // Idempotent resume: the exact content is already there (an earlier owner published it).
    return ctx.ops.fileSha(target) === ctx.ops.sha256(buf) ? 'already' : 'exists';
  }
  try { ctx.ops.unlinkOwnTemp(tmp, id); } catch (err) {
    if (err.code === 'TEMP_MISSING') { owner.ck(); throw owner.halt(`temp ${tmp} vanished after publishing ${target}`); }
    throw err;
  }
  return 'published';
}

function ensureDirs(ctx, owner, anchor, dir, label) {
  const chain = checkChain(ctx.ops, anchor, dir);
  if (chain[chain.length - 1].type !== 'absent') return;
  const rel = path.relative(anchor, dir).split(path.sep);
  let cur = anchor;
  for (const part of rel) {
    cur = path.join(cur, part);
    const id = ctx.ops.lstatId(cur);
    if (id && id.type === 'dir') continue;
    if (id) throw new TxnError(`${cur} is a ${id.type}.`, 'PATH_REFUSED');
    try { owner.exec({ kind: 'mkdir', dst: cur }, `${label}:mkdir`); } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const now = ctx.ops.lstatId(cur);
      if (!now || now.type !== 'dir') throw owner.halt(`${cur} appeared as a ${now && now.type}`);
    }
  }
}

/**
 * RP: move the current file aside into a private attempt folder, verify it is exactly what the plan
 * expected, then publish the new content without replacing. Returns 'replaced' | 'user-removed' |
 * 'user-edited' | 'recreated'. The previous bytes always stay at least at one name.
 */
function replacePreserving(ctx, owner, X, target, buf, expectSha, label) {
  const { ops } = ctx;
  if (ops.fileSha(target) === ops.sha256(buf)) return 'replaced'; // already done (resume)
  // Resume an RP an earlier owner started for this target (F16: ownership evidence must match).
  const recs = owner.journal.load();
  const prior = recs.filter((r) => r.type === 'rp-intent' && r.target === toPosix(target))
    .filter((r) => !recs.some((x) => ['rp-done', 'rp-restored', 'rp-abandoned'].includes(x.type) && x.ref === r.seq)).pop();
  if (prior) {
    const dirRec = recs.find((r) => r.type === 'attempt-dir' && r.ref === prior.seq);
    const attemptDir = path.join(X, 'rp', String(prior.seq));
    const dirNow = ops.lstatId(attemptDir);
    if (dirRec && !ops.sameId(dirNow, dirRec.id)) throw new TxnError(`Attempt folder ${attemptDir} is missing or replaced (F16).`, 'BLOCKED');
    const orig = path.join(attemptDir, 'orig');
    const o = ops.lstatId(orig);
    const t = ops.lstatId(target);
    const blockedBefore = o && o.type === 'dir' && recs.some((r) => r.type === 'nz-result' && r.outcome === 'blocked-before' && r.target === orig);
    if (blockedBefore) {
      // NB: the old owner's RP3 was neutralized before it ran; the blocker stays. Start a fresh attempt.
      owner.append('rp-abandoned', { ref: prior.seq, reason: 'neutralized-before' });
    } else if (!dirRec || !o) {
      if (o || (dirNow && ops.fs.readdirSync(attemptDir).length)) throw new TxnError(`Attempt folder ${attemptDir} has no matching ownership record (F16).`, 'BLOCKED');
      if (!t) { owner.append('rp-skipped-absent', { target: toPosix(target), label, ref: prior.seq }); return 'user-removed'; }
      // RP3 never ran: fall through and start a fresh attempt.
    } else if (!t && ops.fileSha(orig) === prior.expectSha) {
      const r = publishLive(ctx, owner, target, buf, `${label}:rp5`);
      owner.append('rp-done', { ref: prior.seq, outcome: r, orig: toPosix(orig) });
      return r === 'exists' ? 'recreated' : 'replaced';
    } else if (t && ops.fileSha(orig) === prior.expectSha && prior.newSha && ops.fileSha(target) === prior.newSha) {
      // The earlier owner's RP5 completed (its content is at the target); record it, then go on.
      owner.append('rp-done', { ref: prior.seq, outcome: 'completed-earlier', orig: toPosix(orig) });
      if (ops.fileSha(target) === ops.sha256(buf)) return 'replaced';
      expectSha = prior.newSha;
    } else {
      throw new TxnError(`Interrupted replacement of ${target} is in a state recovery cannot prove (orig ${o ? 'present' : 'absent'}, target ${t ? 'present' : 'absent'}).`, 'BLOCKED');
    }
  }
  const cur = ops.lstatId(target);
  if (!cur) { owner.append('rp-skipped-absent', { target: toPosix(target), label }); return 'user-removed'; }
  if (cur.type !== 'file') throw new TxnError(`${target} is a ${cur.type}.`, 'PATH_REFUSED');
  const intent = owner.append('rp-intent', { target: toPosix(target), expectSha, newSha: ops.sha256(buf), expectId: cur, label });
  ctx.fs.mkdirSync(path.join(X, 'rp'), { recursive: true });
  const attemptDir = path.join(X, 'rp', String(intent.seq));
  const dirId = ops.mkdirExcl(attemptDir);
  owner.append('attempt-dir', { ref: intent.seq, path: toPosix(attemptDir), id: dirId });
  const orig = path.join(attemptDir, 'orig');
  try {
    owner.exec({ kind: 'rename', src: target, dst: orig, srcId: cur, srcType: 'file' }, `${label}:rp3`);
  } catch (err) {
    if (err.code === 'BLOCKED' && !ops.lstatId(target) && !ops.lstatId(orig)) { owner.append('rp-skipped-absent', { target: toPosix(target), label }); return 'user-removed'; }
    throw err;
  }
  const moved = ops.lstatId(orig);
  if (!moved) throw owner.halt(`${orig} vanished from a private folder`);
  if (ops.fileSha(orig) !== expectSha || !ops.sameId(moved, cur)) {
    // Edited or replaced after the plan: restore it (never overwrite), keep the user's version.
    try {
      owner.exec({ kind: 'link', src: orig, dst: target, srcId: moved, srcType: 'file' }, `${label}:rpr1`);
    } catch (err) {
      if (err.code === 'EEXIST') throw new TxnError(`${target} was recreated while its edited version was set aside at ${orig}; both kept.`, 'RECONCILE');
      throw err;
    }
    owner.exec({ kind: 'unlink', src: orig, srcId: moved }, `${label}:rpr2`);
    owner.append('rp-restored', { ref: intent.seq, target: toPosix(target) });
    return 'user-edited';
  }
  const r = publishLive(ctx, owner, target, buf, `${label}:rp5`);
  owner.append('rp-done', { ref: intent.seq, outcome: r, orig: toPosix(orig) });
  return r === 'exists' ? 'recreated' : 'replaced';
}

// ---- T7 operations ---------------------------------------------------------------------------------
function alongside(ctx, file, version) {
  if (!ctx.ops.lstatId(file)) return file;
  for (let n = 1; ; n += 1) {
    const alt = `${file}-${version || 'new'}-${n}`;
    if (!ctx.ops.lstatId(alt)) return alt;
  }
}

/**
 * D4: T7 operations are made idempotent across any number of recoveries.
 *   - Each finished operation appends `host-done` {i, entries}; a recovery replays those entries instead
 *     of re-deriving them, so the manifest lists exactly what an uninterrupted run would list.
 *   - Every alternative name a Skill or file is published under (`SKILL.md.new`, `…-<version>-<n>`) is
 *     chosen once and recorded (`alt-target`) BEFORE it is published; a recovery reuses the recorded name.
 *     A new name is allocated only when the recorded one is occupied by content that is not ours
 *     (`alt-occupied`) — never because the run was interrupted. Nothing at an occupied name is touched.
 */
function runHostOps(ctx, owner, X, plan, applied) {
  const { ops } = ctx;
  const anchorHost = plan.targetRoot;
  const recs0 = owner.journal.load();
  const finished = new Map(recs0.filter((r) => r.type === 'host-done').map((r) => [r.i, r.entries]));
  for (let i = 0; i < plan.operations.length; i += 1) {
    if (finished.has(i)) { applied.push(...finished.get(i)); continue; }
    const entries = [];
    const done = (entry) => { entries.push(entry); };
    hostOp(ctx, owner, X, plan, i, anchorHost, done);
    applied.push(...entries);
    owner.append('host-done', { i, entries });
  }
}

/**
 * The recorded alternative name for op `i` under `base`, chosen once (see runHostOps). When an existing
 * alternative of `base` (`base`, `base-<v>-<n>`) already holds exactly `content` — the same shipped Skill
 * offered by an earlier upgrade — that name is reused: nothing new is written and nothing is replaced.
 */
function chooseAlt(ctx, owner, i, base, content) {
  const recs = owner.journal.load();
  const occupied = new Set(recs.filter((r) => r.type === 'alt-occupied' && r.i === i).map((r) => r.path));
  const prior = recs.filter((r) => r.type === 'alt-target' && r.i === i && r.base === toPosix(base) && !occupied.has(r.path)).pop();
  if (prior) return path.resolve(prior.path);
  const want = ctx.ops.sha256(content);
  let p = null;
  const dir = path.dirname(base);
  const stem = path.basename(base);
  let names = [];
  try { names = ctx.fs.readdirSync(dir); } catch { /* none yet */ }
  for (const n of names.filter((x) => x === stem || x.startsWith(`${stem}-`)).sort()) {
    const cand = path.join(dir, n);
    const id = ctx.ops.lstatId(cand);
    if (id && id.type === 'file' && !occupied.has(toPosix(cand)) && ctx.ops.fileSha(cand) === want) { p = cand; break; }
  }
  if (!p) p = alongside(ctx, base, ctx.version);
  owner.append('alt-target', { i, base: toPosix(base), path: toPosix(p) });
  return p;
}

/** Publishes `content` at the recorded alternative of `base`; returns the name it is now at. */
function publishAlt(ctx, owner, i, base, content, label) {
  for (;;) {
    const p = chooseAlt(ctx, owner, i, base, content);
    const r = publishLive(ctx, owner, p, content, label);
    if (r !== 'exists') return p; // 'published', or 'already' (ours, from an interrupted run)
    owner.append('alt-occupied', { i, path: toPosix(p) }); // someone else's file: left untouched
  }
}

function hostOp(ctx, owner, X, plan, i, anchorHost, done) {
  const { ops } = ctx;
  const op = plan.operations[i];
  {
    const to = op.to ? path.resolve(op.to) : null;
    switch (op.op) {
      case 'swap-dirs': case 'copy-dir-tool': break;
      case 'mkdir': {
        ensureDirs(ctx, owner, anchorHost, to, 'T7a');
        if (op.keep && !ops.lstatId(path.join(to, '.gitkeep'))) publishLive(ctx, owner, path.join(to, '.gitkeep'), Buffer.alloc(0), 'T7a:gitkeep');
        done({ op: 'mkdir', path: toPosix(to) });
        break;
      }
      case 'copy-dir': {
        if (plan.toolPayload && plan.toolPayload.includes(to)) break; // tool code handled by the swap
        if (ops.lstatId(to)) {
          // Resume: this transaction's own T7b move already put it there.
          const recs = owner.journal.load();
          const doneRefs = new Set(recs.filter((r) => r.type === 'op-done' && r.result === 'ok').map((r) => r.ref));
          const ours = recs.some((r) => r.type === 'op-intent' && r.label === 'T7b' && r.op.dst === to && doneRefs.has(r.seq) && ops.sameId(ops.lstatId(to), r.op.srcId));
          done(ours ? { op: 'copy-dir', path: toPosix(to), from: toPosix(op.from) } : { op: 'copy-dir-skipped', path: toPosix(to) });
          break;
        }
        ensureDirs(ctx, owner, anchorHost, path.dirname(to), 'T7b');
        const stage = path.join(X, 'data', crypto.randomBytes(4).toString('hex'));
        ctx.fs.mkdirSync(path.join(X, 'data'), { recursive: true });
        ops.copyTreeExcl(path.resolve(op.from), stage);
        const sid = ops.lstatId(stage);
        try { owner.exec({ kind: 'rename', src: stage, dst: to, srcId: sid, srcType: 'dir' }, 'T7b'); } catch (err) { if (err.code !== 'BLOCKED' && err.code !== 'EEXIST') throw err; }
        done({ op: 'copy-dir', path: toPosix(to), from: toPosix(op.from) });
        break;
      }
      case 'write-template': {
        const content = Buffer.from(getTemplate(op.template), 'utf8');
        ensureDirs(ctx, owner, anchorHost, path.dirname(to), 'T7c');
        // Templates are planned only for absent files, so content already there and identical is ours.
        if (publishLive(ctx, owner, to, content, 'T7c') !== 'exists') done({ op: 'write-template', path: toPosix(to), template: op.template, sha256: ops.sha256(content) });
        if (op.template === 'credentials.template.json') {
          const gi = path.join(path.dirname(to), '.gitignore');
          if (publishLive(ctx, owner, gi, Buffer.from(CREDENTIALS_GITIGNORE, 'utf8'), 'T7c:gi') !== 'exists') done({ op: 'write-file', path: toPosix(gi) });
        }
        break;
      }
      case 'write-config': {
        const { stampConfig } = require('../apply')._internals;
        const content = Buffer.from(`${JSON.stringify(stampConfig(op.config, ctx.now), null, 2)}\n`);
        const r = publishLive(ctx, owner, to, content, 'T7d');
        done({ op: r === 'exists' ? 'config-kept' : 'write-config', path: toPosix(to), sha256: ops.sha256(content) });
        break;
      }
      case 'copy-file': {
        const content = ctx.fs.readFileSync(path.resolve(op.from));
        ensureDirs(ctx, owner, anchorHost, path.dirname(to), 'T7e');
        let written = to;
        if (op.skillAction === 'replace-unmodified' || op.skillAction === 'overwrite') {
          const r = replacePreserving(ctx, owner, X, to, content, op.expectSha, `T7e:${op.skill}`);
          if (r === 'user-removed') { done({ op: 'skill-user-removed', path: toPosix(to) }); break; }
          if (r === 'user-edited' || r === 'recreated') written = publishAlt(ctx, owner, i, `${to}.new`, content, `T7e:${op.skill}:new`);
        } else if (op.skillAction === 'write-new-alongside') {
          written = publishAlt(ctx, owner, i, to, content, `T7e:${op.skill || 'file'}`);
        } else if (publishLive(ctx, owner, written, content, `T7e:${op.skill || 'file'}`) === 'exists') {
          written = publishAlt(ctx, owner, i, to.endsWith('.new') ? to : `${to}.new`, content, `T7e:${op.skill || 'file'}:alt`);
        }
        done({ op: 'copy-file', path: toPosix(written), sha256: ops.sha256(content), skill: op.skill || null });
        break;
      }
      case 'write-file': {
        const content = Buffer.from(op.content, 'utf8');
        if (ops.lstatId(to)) {
          const expect = plan.baselines[toPosix(to)];
          const r = replacePreserving(ctx, owner, X, to, content, expect && expect.sha256, `T7f:${path.basename(to)}`);
          if (r !== 'replaced') { done({ op: `fragment-${r}`, path: toPosix(to) }); break; }
        } else {
          ensureDirs(ctx, owner, anchorHost, path.dirname(to), 'T7f');
          if (publishLive(ctx, owner, to, content, `T7f:${path.basename(to)}`) === 'exists') { done({ op: 'fragment-recreated', path: toPosix(to) }); break; }
        }
        done({ op: 'write-file', path: toPosix(to), sha256: ops.sha256(content) });
        break;
      }
      case 'git-init': {
        // Q-GI (directive): journaled, additive, only when .git is absent; never deletes a partial .git.
        const git = path.join(to, '.git');
        const recs = owner.journal.load();
        const unfinished = recs.filter((r) => r.type === 'git-init-intent').find((r) => !recs.some((x) => x.type === 'git-init-result' && x.ref === r.seq));
        if (unfinished && ops.lstatId(git)) {
          // An interrupted git init: adopt the repository only if git itself validates it; otherwise
          // keep it untouched for inspection. A partial .git is never deleted.
          let valid = false;
          try { valid = String(ctx.execFileSync('git', ['-C', to, 'rev-parse', '--is-inside-work-tree'], { stdio: 'pipe', encoding: 'utf8', windowsHide: true })).trim() === 'true'; } catch { valid = false; }
          owner.append('git-init-result', { ref: unfinished.seq, ok: valid, adopted: valid });
          if (!valid) throw new TxnError(`An interrupted git init left ${git} incomplete; it is kept for you to inspect (reconcile-required).`, 'RECONCILE');
          done({ op: 'git-init-adopted', path: toPosix(to) });
          break;
        }
        if (unfinished) owner.append('git-init-result', { ref: unfinished.seq, ok: false, note: 'git did not create .git; retried' });
        if (ops.lstatId(git)) { done({ op: 'git-init-skipped', path: toPosix(to) }); break; }
        owner.ck();
        const intent = owner.append('git-init-intent', { to: toPosix(to) });
        if (typeof ctx.hooks.crash === 'function') ctx.hooks.crash('before:T7i:git-init');
        try { ctx.execFileSync('git', ['init', '-q'], { cwd: to, stdio: 'pipe', windowsHide: true }); } catch (err) {
          owner.append('git-init-result', { ref: intent.seq, ok: false, code: err.status || err.code || null });
          throw new TxnError(`git init in ${to} failed; any partial .git is kept for you to inspect.`, 'RECONCILE');
        }
        if (typeof ctx.hooks.crash === 'function') ctx.hooks.crash('after:T7i:git-init');
        const g = ops.lstatId(git);
        owner.append('git-init-result', { ref: intent.seq, ok: Boolean(g && g.type === 'dir') });
        if (!g || g.type !== 'dir') throw new TxnError(`git init reported success but ${git} is not a directory.`, 'RECONCILE');
        done({ op: 'git-init', path: toPosix(to) });
        break;
      }
      case 'write-manifest': break; // written last, below
      default: throw new TxnError(`Plan operation ${op.op} has no transactional protocol; refused.`, 'BLOCKED');
    }
  }
}

/**
 * T7g. D4: the complete manifest is built once and recorded in the journal (`manifest-intent`, exact
 * bytes) before it is published; a recovery publishes those same bytes, so the version, the Skill hashes
 * and every entry survive any number of interruptions.
 */
function writeManifest(ctx, owner, X, plan, applied, txid) {
  const target = path.join(plan.toolRoot, '.install_manifest.json');
  const prior = owner.journal.load().filter((r) => r.type === 'manifest-intent').pop();
  let buf;
  if (prior) buf = Buffer.from(prior.content, 'utf8');
  else {
    const { buildManifest } = require('../apply');
    const mf = buildManifest(plan, applied, ctx.now);
    mf.manifestVersion = 2;
    mf.version = ctx.version;
    mf.txid = txid;
    mf.skills = Object.fromEntries(applied.filter((e) => e.skill && e.path.endsWith('/SKILL.md')).map((e) => [e.skill, e.sha256]));
    // Skills not (re)written by this run keep their baseline: an identical one is the shipped file; a
    // customised one (or a replacement the team edited meanwhile) keeps the hash it was installed with.
    for (const [name, s] of Object.entries(plan.skillState || {})) {
      if (mf.skills[name]) continue;
      if (s.action === 'skip-identical' && s.currentHash) mf.skills[name] = s.currentHash;
      else if (s.installedHash) mf.skills[name] = s.installedHash;
    }
    // P2 (M-OLD1): exact shipped entry points with their installed hashes.
    const { ENTRY_ALLOWLIST } = require('../../platform_paths/callerGuard');
    mf.entryPoints = Object.fromEntries(ENTRY_ALLOWLIST.map((rel) => [rel, ctx.ops.fileSha(path.join(plan.toolRoot, rel))]).filter(([, v]) => v));
    buf = Buffer.from(`${JSON.stringify(mf, null, 2)}\n`);
    owner.append('manifest-intent', { sha256: ctx.ops.sha256(buf), content: buf.toString('utf8') });
  }
  const mf = JSON.parse(buf.toString('utf8'));
  if (ctx.ops.fileSha(target) === ctx.ops.sha256(buf)) return mf; // already published (resume)
  if (ctx.ops.lstatId(target)) {
    const r = replacePreserving(ctx, owner, X, target, buf, ctx.ops.fileSha(target), 'T7g:manifest');
    if (r !== 'replaced') throw new TxnError(`The install manifest changed during the upgrade (${r}); the new one was not written.`, 'RECONCILE');
  } else publishLive(ctx, owner, target, buf, 'T7g:manifest');
  return mf;
}

module.exports = { makeContext, checkChain, sameChain, openTransactions, readDecision, decide, publishLive, replacePreserving, runHostOps, writeManifest, ensureDirs, UPGRADE_DIR, MARKER, TERMINAL, toPosix, legacy, checkPlatform };
