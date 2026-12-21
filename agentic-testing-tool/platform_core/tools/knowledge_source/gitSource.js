'use strict';

// Read-only Git access to an approved source.
//
// Only the commands in READ_ONLY_COMMANDS can be run, each with hooks, submodules, LFS downloads, prompts
// and symbolic links switched off. A sync clones into a temporary work folder, copies the approved files
// into the cache, then deletes the work folder — the Git repository itself is never kept.

const { execFileSync: nodeExecFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { KnowledgeSourceError, redactText, redactUrl } = require('./errors');
const { matchesAny, isAllowedDocument, DOCUMENT_EXTENSIONS } = require('./glob');
const cache = require('./cache');

const READ_ONLY_COMMANDS = Object.freeze(['ls-remote', 'clone', 'sparse-checkout', 'checkout', 'log', 'ls-files']);
const REGULAR_FILE_MODES = Object.freeze(['100644', '100755']);

const isTestRunner = () => Boolean(process.env.NODE_TEST_CONTEXT);

/** Options that apply to every Git call: nothing from the source may execute, prompt, or reach outside. */
function safetyConfig() {
  const c = [
    'core.hooksPath=/dev/null', 'core.symlinks=false', 'core.fsmonitor=false', 'core.longpaths=true',
    'submodule.recurse=false', 'fetch.recurseSubmodules=false', 'protocol.ext.allow=never',
    `protocol.file.allow=${isTestRunner() ? 'always' : 'never'}`, 'advice.detachedHead=false', 'gc.auto=0',
  ];
  return c.flatMap((kv) => ['-c', kv]);
}

function git(args, { cwd, execFileSync = nodeExecFileSync, timeoutMs = 300000 } = {}) {
  if (!READ_ONLY_COMMANDS.includes(args[0])) throw new KnowledgeSourceError(`Git command "${args[0]}" is not a permitted read-only command.`, 'GIT_COMMAND_REFUSED');
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1', GIT_ASKPASS: '', GCM_INTERACTIVE: 'never' };
  return execFileSync('git', [...safetyConfig(), ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
}

/** Turns a Git failure into a typed error whose message carries no URL credential and no source content. */
function gitFailure(err, definition) {
  if (err instanceof KnowledgeSourceError) return err;
  const stderr = redactText(String((err && err.stderr) || (err && err.message) || ''));
  const where = `${redactUrl(definition.repoUrl)} (${definition.branch})`;
  if (err && err.code === 'ENOENT') return new KnowledgeSourceError('Git is not installed or not on PATH (PREREQ-GIT-REMOTE).', 'SOURCE_UNAVAILABLE');
  if (/authentication failed|could not read username|permission denied|access denied|\b40[13]\b|terminal prompts disabled|invalid credentials/i.test(stderr)) return new KnowledgeSourceError(`Read access to ${where} was refused with the machine's existing Git authentication. Nothing was read.`, 'ACCESS_DENIED');
  if (/remote branch .* not found|couldn't find remote ref|could not find remote branch/i.test(stderr)) return new KnowledgeSourceError(`Branch "${definition.branch}" does not exist at ${redactUrl(definition.repoUrl)}.`, 'BRANCH_NOT_FOUND');
  return new KnowledgeSourceError(`The repository ${where} could not be reached. The last synchronized cache, if any, is still usable but may be out of date.`, 'SOURCE_UNAVAILABLE');
}

/** Asks the remote for the branch head without downloading anything. */
function remoteHead(definition, deps = {}) {
  let out;
  try { out = git(['ls-remote', '--heads', '--', definition.repoUrl, `refs/heads/${definition.branch}`], { ...deps, timeoutMs: 60000 }); } catch (err) { throw gitFailure(err, definition); }
  const m = /^([0-9a-f]{40,64})\s+refs\/heads\//m.exec(out);
  if (!m) throw new KnowledgeSourceError(`Branch "${definition.branch}" does not exist at ${redactUrl(definition.repoUrl)}.`, 'BRANCH_NOT_FOUND');
  return m[1];
}

const metadataPaths = (definition) => definition.metadataFiles.map((m) => m.path);

function copyInto(rootDir, rel, fromAbs) {
  const dest = path.resolve(rootDir, rel);
  if (!cache.within(rootDir, dest)) throw new KnowledgeSourceError('A source path tried to leave the cache folder. Synchronization stopped.', 'PATH_NOT_ALLOWED');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(fromAbs, dest);
  return fs.statSync(dest).size;
}

/**
 * Synchronizes one approved source into its cache folder and returns what was stored.
 * The previous cache stays in place until the new one is complete, so a failed sync loses nothing.
 * @param {{definition: object, base: string, dir: string, execFileSync?: Function}} opts
 */
function syncSource({ definition, base, dir, execFileSync }) {
  const deps = { execFileSync };
  const limitBytes = definition.policy.maxCacheMb * 1024 * 1024;
  const work = path.join(dir, `.work-${process.pid}`);
  const staged = path.join(dir, `.staged-${process.pid}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const d of [work, staged]) cache.removeTree(base, d);

  try {
    try {
      git(['clone', '--quiet', '--depth', '1', '--single-branch', '--branch', definition.branch, '--no-tags', '--filter=blob:none', '--sparse', '--no-checkout', '--template=', '--', definition.repoUrl, work], deps);
      const patterns = [...definition.include.map((g) => `/${g}`), ...definition.exclude.map((g) => `!/${g}`), ...metadataPaths(definition).map((p) => `/${p}`)];
      git(['sparse-checkout', 'set', '--no-cone', ...patterns], { ...deps, cwd: work });
      git(['checkout', '--quiet', definition.branch], { ...deps, cwd: work });
    } catch (err) { throw gitFailure(err, definition); }

    const [commit, commitDate] = git(['log', '-1', '--format=%H%n%cI'], { ...deps, cwd: work }).trim().split('\n');
    // The index lists every tracked path with its mode, so links (120000) and submodules (160000) are
    // recognised by Git's own record, not by how they happen to look on this file system.
    const tracked = git(['ls-files', '-s', '-z'], { ...deps, cwd: work }).split('\0').filter(Boolean).map((line) => {
      const tab = line.indexOf('\t');
      return { mode: line.slice(0, 6), rel: line.slice(tab + 1) };
    });

    if (cache.dirSize(work) > limitBytes * 4) throw new KnowledgeSourceError(`The download for "${definition.id}" is far larger than its cache limit (${definition.policy.maxCacheMb} MB). Narrow the include patterns or raise policy.maxCacheMb.`, 'CACHE_LIMIT_EXCEEDED');

    const stagedDocs = cache.docsDir(staged);
    const stagedMeta = cache.metaDir(staged);
    const wantedMeta = new Set(metadataPaths(definition));
    let bytes = 0;
    const documents = [];
    const skipped = { excluded: 0, notRegularFile: 0, notDocument: 0 };
    for (const { mode, rel } of tracked.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))) {
      const isMeta = wantedMeta.has(rel);
      if (!isMeta && !isAllowedDocument(definition, rel)) { if (matchesAny(rel, definition.include)) skipped[matchesAny(rel, definition.exclude) ? 'excluded' : 'notDocument'] += 1; continue; }
      if (!REGULAR_FILE_MODES.includes(mode)) { skipped.notRegularFile += 1; continue; }
      const from = path.resolve(work, rel);
      let st = null;
      try { st = fs.lstatSync(from); } catch { continue; } // outside the sparse checkout
      if (!cache.within(work, from) || !st.isFile() || st.isSymbolicLink()) { skipped.notRegularFile += 1; continue; }
      bytes += st.size;
      if (bytes > limitBytes) throw new KnowledgeSourceError(`The approved documents of "${definition.id}" exceed its cache limit (${definition.policy.maxCacheMb} MB). Nothing was stored. Narrow the include patterns or raise policy.maxCacheMb.`, 'CACHE_LIMIT_EXCEEDED');
      if (isMeta) copyInto(stagedMeta, rel, from);
      if (isAllowedDocument(definition, rel)) { copyInto(stagedDocs, rel, from); documents.push(rel); }
    }
    fs.mkdirSync(stagedDocs, { recursive: true });
    return { staged, commit, commitDate, documents, bytes, skipped };
  } catch (err) {
    cache.removeTree(base, staged);
    throw err;
  } finally {
    cache.removeTree(base, work); // the Git repository is never kept
  }
}

/** Replaces the live cache content with a completed staged sync. */
function promoteStaged({ base, dir, staged }) {
  for (const name of ['docs', 'meta', 'index.json', 'manifest.json']) {
    cache.removeTree(base, path.join(dir, name));
    const from = path.join(staged, name);
    if (fs.existsSync(from)) fs.renameSync(from, path.join(dir, name));
  }
  cache.removeTree(base, staged);
}

module.exports = { READ_ONLY_COMMANDS, DOCUMENT_EXTENSIONS, git, remoteHead, syncSource, promoteStaged, isAllowedDocument, safetyConfig };
