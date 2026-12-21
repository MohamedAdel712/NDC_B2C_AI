'use strict';

// The local cache of approved source documents.
//
//   <cache base>/<project key>/<source id>/
//       docs/            only files that match the approved include patterns and no exclude pattern
//       meta/            the optional metadata files a definition names (never indexed, never returned)
//       index.json       the generic section index (no document text)
//       manifest.json    which commit, which approved definition, which project
//
// The cache base is outside the platform repository. It holds no Git repository, so no remote URL, no
// credential and no hook can live in it.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { unsafeRootReason } = require('../run_manager/targetWrites');
const { realPathOf } = require('../run_manager/pathBoundary');
const { KnowledgeSourceError } = require('./errors');

const ENV_CACHE = 'AGENTIC_TESTING_KNOWLEDGE_CACHE';
const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const within = (root, p) => { const r = path.relative(norm(root), norm(p)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

function defaultCacheBase(env = process.env) {
  if (process.platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agentic-testing', 'knowledge');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'agentic-testing', 'knowledge');
  return path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'agentic-testing', 'knowledge');
}

/**
 * Resolves and validates the cache base. It must be absolute, must not be a broad or system folder, and must
 * not sit inside (or contain) any platform root — so registering a source can never widen what the platform
 * itself may read or write.
 * @param {{env?: object, roots: {toolRoot?: string, dataRoot: string, targetRoot?: string}}} opts
 */
function resolveCacheBase({ env = process.env, roots }) {
  const raw = env[ENV_CACHE];
  const base = raw ? String(raw) : defaultCacheBase(env);
  if (!path.isAbsolute(base) || base.includes('\0')) throw new KnowledgeSourceError(`${ENV_CACHE} must be an absolute path.`, 'CACHE_PATH_NOT_ALLOWED');
  const real = realPathOf(path.resolve(base));
  const reason = unsafeRootReason(real);
  if (reason) throw new KnowledgeSourceError(`The knowledge cache location is not allowed: it is ${reason}.`, 'CACHE_PATH_NOT_ALLOWED');
  for (const [name, root] of Object.entries(roots || {})) {
    if (!root || typeof root !== 'string') continue;
    const r = realPathOf(path.resolve(root));
    if (within(r, real) || within(real, r)) throw new KnowledgeSourceError(`The knowledge cache must be outside the platform's ${name}.`, 'CACHE_PATH_NOT_ALLOWED');
  }
  return real;
}

/** A stable key for one project (one data root). Two projects never share a cache folder. */
function projectKeyOf(dataRoot) {
  return crypto.createHash('sha256').update(norm(realPathOf(path.resolve(dataRoot)))).digest('hex').slice(0, 16);
}

/**
 * The folder of one source of one project. Refuses an id that is not a plain name, and refuses a folder
 * that resolves (through a link or junction) to anywhere outside the cache base.
 */
function sourceDirOf(base, dataRoot, sourceId) {
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(String(sourceId))) throw new KnowledgeSourceError('A source id must be a plain lowercase name.', 'PATH_NOT_ALLOWED');
  const dir = path.join(base, projectKeyOf(dataRoot), sourceId);
  for (const p of [path.dirname(dir), dir]) {
    let st = null;
    try { st = fs.lstatSync(p); } catch { /* not there yet */ }
    if (st && st.isSymbolicLink()) throw new KnowledgeSourceError('The knowledge cache folder is a link. It is refused so the cache cannot be redirected elsewhere.', 'CACHE_PATH_NOT_ALLOWED');
    if (st && !within(base, realPathOf(p))) throw new KnowledgeSourceError('The knowledge cache folder resolves outside the cache base.', 'CACHE_PATH_NOT_ALLOWED');
  }
  return dir;
}

/** Total size in bytes of a folder, without following links. */
function dirSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(p);
      else { try { total += fs.lstatSync(p).size; } catch { /* vanished */ } }
    }
  }
  return total;
}

/** Deletes a folder that is provably inside the cache base. Never follows a link out of it. */
function removeTree(base, dir) {
  const d = path.resolve(dir);
  if (!within(base, d) || norm(d) === norm(base)) throw new KnowledgeSourceError('Refusing to delete a folder outside the knowledge cache.', 'CACHE_PATH_NOT_ALLOWED');
  let st = null;
  try { st = fs.lstatSync(d); } catch { return false; }
  if (st.isSymbolicLink()) { fs.unlinkSync(d); return true; }
  try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {
    // Git marks object files read-only on Windows; clear the flag and try once more.
    const stack = [d];
    while (stack.length) {
      const cur = stack.pop();
      let entries = [];
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        const p = path.join(cur, e.name);
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) stack.push(p); else { try { fs.chmodSync(p, 0o666); } catch { /* best effort */ } }
      }
    }
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  return true;
}

const CURRENT_SCHEMA = 'knowledge-current/1';
const VERSION_ID_RE = /^[0-9a-f]{7,64}__[0-9a-f]{12}$/;

/**
 * Where a cache's content lives. Given a source folder that holds a valid `current.json`, that is the current version's
 * folder (versions.js); given anything else — a version folder, a staging folder, or a cache written before versions
 * existed — it is the folder itself. So every path helper below works for all three, and no caller names the layout.
 */
function contentDir(dir) {
  try {
    const cur = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8'));
    if (cur && cur.schema === CURRENT_SCHEMA && VERSION_ID_RE.test(String(cur.versionId))) {
      const v = path.join(dir, 'versions', cur.versionId);
      const st = fs.lstatSync(v);
      if (st.isDirectory() && !st.isSymbolicLink()) return v;
    }
  } catch { /* no pointer: the folder is its own content */ }
  return dir;
}

const manifestFile = (dir) => path.join(contentDir(dir), 'manifest.json');
const indexFile = (dir) => path.join(contentDir(dir), 'index.json');
const docsDir = (dir) => path.join(contentDir(dir), 'docs');
const metaDir = (dir) => path.join(contentDir(dir), 'meta');

/** Bytes of one version's own content (documents, metadata, index, manifest) — not its siblings, not snapshots. */
function contentBytes(dir) {
  const c = contentDir(dir);
  let total = dirSize(path.join(c, 'docs')) + dirSize(path.join(c, 'meta'));
  for (const f of ['index.json', 'manifest.json']) { try { total += fs.lstatSync(path.join(c, f)).size; } catch { /* absent */ } }
  return total;
}

/**
 * Reads a cache for use. It must exist, belong to this project and this source, and have been built from the
 * definition that is approved right now — a cache built from an older definition could hold paths that the
 * current definition excludes.
 */
function openCache(dir, { dataRoot, sourceId, fingerprint }) {
  let manifest;
  let index;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile(dir), 'utf8'));
    index = JSON.parse(fs.readFileSync(indexFile(dir), 'utf8'));
  } catch {
    throw new KnowledgeSourceError(`Knowledge source "${sourceId}" has no local cache yet. Run: sync --source ${sourceId}`, 'CACHE_MISSING');
  }
  if (manifest.sourceId !== sourceId || manifest.projectKey !== projectKeyOf(dataRoot) || index.sourceId !== sourceId) throw new KnowledgeSourceError('The knowledge cache does not belong to this project and source. It is refused.', 'CACHE_FOREIGN');
  if (manifest.definitionSha256 !== fingerprint) throw new KnowledgeSourceError(`The cache of "${sourceId}" was built from an earlier definition. Run sync again before using it.`, 'CACHE_STALE_DEFINITION');
  return { manifest, index };
}

/** Reads one cached document by its source-relative path, refusing anything that leaves `docs/`. */
function readDocument(dir, rel) {
  const root = docsDir(dir);
  const abs = path.resolve(root, rel);
  if (!within(root, abs) || !within(realPathOf(root), realPathOf(abs))) throw new KnowledgeSourceError('A document path left the cache folder.', 'PATH_NOT_ALLOWED');
  let st;
  try { st = fs.lstatSync(abs); } catch { throw new KnowledgeSourceError('The requested document is not in the cache.', 'DOCUMENT_NOT_CACHED'); } // never echo the path
  if (!st.isFile()) throw new KnowledgeSourceError('A cached document is not a regular file.', 'PATH_NOT_ALLOWED');
  return fs.readFileSync(abs, 'utf8').replace(/^﻿/, '');
}

module.exports = {
  ENV_CACHE, defaultCacheBase, resolveCacheBase, projectKeyOf, sourceDirOf, dirSize, removeTree,
  manifestFile, indexFile, docsDir, metaDir, openCache, readDocument, within,
  CURRENT_SCHEMA, VERSION_ID_RE, contentDir, contentBytes,
};
