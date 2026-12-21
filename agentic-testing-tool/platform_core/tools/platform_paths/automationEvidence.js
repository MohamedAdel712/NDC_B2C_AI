// Automation Root identity EVIDENCE — signals about which project a folder is, and an ASSESSMENT of how they compare
// with the evidence recorded when the identity was established.
//
// Evidence SUPPORTS a human decision; it never decides identity on its own:
//   - explicit CONTRADICTIONS (a different build-manifest identity, disjoint git remotes, disjoint repository root
//     commits) stop adoption/relocation until a person reviews them through the documented recovery workflow
//     (`automation-root refresh-evidence --accept-contradiction ...`);
//   - QUALITY grades what agrees: strong | moderate | weak. Weak evidence needs an explicit `--accept-weak-evidence`;
//   - content drift (files added/changed/removed) is REPORTED, never a refusal — a large legitimate refactor must
//     not make a project unusable. There is no overlap threshold.
// Signals that only identify the enclosing REPOSITORY (remotes, root commits) say nothing about which folder inside
// it is meant when the automation project shares that repository with the platform; they are marked
// non-discriminating then and cannot raise the quality on their own.
//
// Depends only on node built-ins and ./automationIdentity (content fingerprint), never on paths.js.

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const identity = require('./automationIdentity');

const { fold } = identity._internals;

function git(root, args, exec = execFileSync) {
  try {
    return String(exec('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })).trim();
  } catch {
    return null;
  }
}

/** Normalizes a remote URL to `host/owner/repo` — scheme, credentials, port-less ssh syntax and `.git` removed. */
function normalizeRemote(url) {
  let u = String(url).trim();
  if (!u) return null;
  u = u.replace(/^[a-z+]+:\/\//i, ''); // https://, ssh://, git://
  u = u.replace(/^[^@/]+@/, ''); // user[:password]@ — credentials never kept
  const scp = /^([^:/]+):(?!\d+\/)(.+)$/.exec(u); // git@host:org/repo (already stripped to host:org/repo)
  if (scp) u = `${scp[1]}/${scp[2]}`;
  u = u.replace(/:\d+\//, '/').replace(/\.git$/i, '').replace(/\/+$/, '');
  return u.toLowerCase();
}

function gitRemotes(root, exec) {
  const out = git(root, ['remote', '-v'], exec);
  if (!out) return [];
  const set = new Set();
  for (const line of out.split(/\r?\n/)) {
    const url = line.split(/\s+/)[1];
    const n = url ? normalizeRemote(url) : null;
    if (n) set.add(n);
  }
  return Array.from(set).sort();
}

function repoTopLevel(dir, exec) {
  const out = git(dir, ['rev-parse', '--show-toplevel'], exec);
  return out ? identity.canonicalPath(out) : null;
}

const firstTag = (xml, tag) => {
  const m = new RegExp(`<${tag}>\\s*([^<\\s][^<]*?)\\s*</${tag}>`).exec(xml);
  return m ? m[1] : null;
};

/** The project's own build-manifest identity (maven / npm / gradle), or null when none is recognised. */
function buildManifest(root, fsImpl = fs) {
  const read = (rel) => { try { return fsImpl.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } };
  const pom = read('pom.xml');
  if (pom) {
    const parent = /<parent>([\s\S]*?)<\/parent>/.exec(pom);
    const own = pom.replace(/<parent>[\s\S]*?<\/parent>/, '').replace(/<(dependencies|dependencyManagement|build|profiles|plugins|reporting)>[\s\S]*?<\/\1>/g, '');
    const groupId = firstTag(own, 'groupId') || (parent ? firstTag(parent[1], 'groupId') : null);
    const artifactId = firstTag(own, 'artifactId');
    if (artifactId) return { kind: 'maven', groupId: groupId || null, artifactId };
  }
  const pkg = read('package.json');
  if (pkg) {
    try { const j = JSON.parse(pkg); if (j && typeof j.name === 'string' && j.name) return { kind: 'npm', name: j.name }; } catch { /* not a manifest we can read */ }
  }
  const settings = read('settings.gradle') || read('settings.gradle.kts');
  if (settings) {
    const m = /rootProject\.name\s*=\s*["']([^"']+)["']/.exec(settings);
    if (m) return { kind: 'gradle', name: m[1] };
  }
  return null;
}

const manifestKey = (m) => (m ? JSON.stringify(Object.keys(m).sort().reduce((o, k) => { o[k] = m[k]; return o; }, {})) : null);
const describeManifest = (m) => (!m ? 'none' : m.kind === 'maven' ? `maven ${m.groupId || '?'}:${m.artifactId}` : `${m.kind} ${m.name}`);

/**
 * Every signal for the folder at `root`. Path-free by construction (safe for the Git-tracked shared identity).
 * @param {string} root
 * @param {{toolRoot?: string, now?: Date, fs?: object, execFileSync?: Function}} [opts]
 */
function collectEvidence(root, opts = {}) {
  const fsImpl = opts.fs || fs;
  const content = identity.computeEvidence(root, { fs: fsImpl, execFileSync: opts.execFileSync });
  const top = repoTopLevel(root, opts.execFileSync);
  const toolTop = opts.toolRoot ? repoTopLevel(opts.toolRoot, opts.execFileSync) : null;
  return {
    computedAt: (opts.now || new Date()).toISOString(),
    algorithm: content.algorithm,
    buildManifest: buildManifest(root, fsImpl),
    remotes: gitRemotes(root, opts.execFileSync),
    repoRootCommits: content.gitRootCommits || [],
    repoSharedWithPlatform: Boolean(top && toolTop && fold(top) === fold(toolTop)),
    fileCount: content.fileCount,
    truncated: content.truncated,
    hashedFiles: content.hashedFiles,
    pathsDigest: content.pathsDigest,
    contentDigest: content.contentDigest,
    buckets: content.buckets,
  };
}

const intersects = (a, b) => (a || []).some((x) => (b || []).includes(x));

/**
 * Compare `current` with the `recorded` evidence. Returns
 *   { quality: 'strong'|'moderate'|'weak'|'contradicted', contradictions: [{signal, recorded, now}], supporting: [..],
 *     nonDiscriminating: [..], content: {...} }
 */
function assessEvidence(recorded, current) {
  const contradictions = [];
  const supporting = [];
  const nonDiscriminating = [];
  if (!recorded || !current) {
    return { quality: 'weak', contradictions, supporting, nonDiscriminating, content: null, note: 'no recorded evidence to compare against' };
  }
  const shared = Boolean(recorded.repoSharedWithPlatform || current.repoSharedWithPlatform);

  // Build manifest — the project's own declared identity.
  const rm = recorded.buildManifest || null;
  const cm = current.buildManifest || null;
  let manifestMatch = false;
  if (rm && cm) {
    if (manifestKey(rm) === manifestKey(cm)) { manifestMatch = true; supporting.push(`build manifest matches (${describeManifest(cm)})`); }
    else contradictions.push({ signal: 'build-manifest', recorded: describeManifest(rm), now: describeManifest(cm) });
  } else if (rm && !cm) {
    contradictions.push({ signal: 'build-manifest', recorded: describeManifest(rm), now: 'none' });
  }

  // Git remotes — identify the repository.
  const rr = recorded.remotes || [];
  const cr = current.remotes || [];
  let remoteMatch = false;
  if (rr.length && cr.length) {
    if (intersects(rr, cr)) {
      remoteMatch = true;
      (shared ? nonDiscriminating : supporting).push(`git remote matches (${cr.filter((r) => rr.includes(r)).join(', ')})`);
    } else {
      contradictions.push({ signal: 'remotes', recorded: rr.join(', '), now: cr.join(', ') });
    }
  }

  // Repository root commits — identify the repository's history.
  const rc = recorded.repoRootCommits || [];
  const cc = current.repoRootCommits || [];
  let rootMatch = false;
  if (rc.length && cc.length) {
    if (intersects(rc, cc)) {
      rootMatch = true;
      (shared ? nonDiscriminating : supporting).push('repository root commits match');
    } else {
      contradictions.push({ signal: 'repo-root-commits', recorded: rc.join(', '), now: cc.join(', ') });
    }
  }

  // Content — reported, never a refusal.
  const content = identity.compareEvidence(
    { ...recorded, gitRootCommits: null },
    { ...current, gitRootCommits: null },
  );
  const continuity = content.contentDigest === 'equal' || (content.buckets && content.buckets.unchanged > 0);
  if (continuity) supporting.push(content.contentDigest === 'equal' ? 'content identical' : `content continuity (${content.buckets.unchanged}/${content.buckets.total} top-level areas unchanged)`);

  let quality;
  if (contradictions.length) quality = 'contradicted';
  else if (manifestMatch && ((remoteMatch && !shared) || continuity)) quality = 'strong';
  else if (manifestMatch || (!shared && (remoteMatch || rootMatch))) quality = 'moderate';
  else quality = 'weak';
  if (shared) nonDiscriminating.push('the automation project shares its git repository with the platform, so remotes and root commits do not identify the folder');

  return { quality, contradictions, supporting, nonDiscriminating, content };
}

module.exports = { collectEvidence, assessEvidence, buildManifest, normalizeRemote, gitRemotes, repoTopLevel, describeManifest };
