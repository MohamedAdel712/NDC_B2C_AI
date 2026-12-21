// Safe extraction of a release tarball into the version store (ARCHITECTURE.md §9.3.3). No tar reader is
// written here: npm's own extractor unpacks, with flags that stop scripts, network, bin links and user
// configuration, and every result is then validated independently of npm against the payload manifest.
//
//   1. The tarball's SHA-256 must equal every expected value (SHA256SUMS and release.json) before npm
//      ever sees it.
//   2. Leftovers of an interrupted extraction (.versions/.incoming/*) are deleted first.
//   3. npm runs as `node <npm-cli.js> install …` with an argument array (no shell), from a working
//      directory outside the tool folder, into a fresh .versions/.incoming/x-<random>/.
//   4. Any `warn tar` / TAR_ENTRY line fails the extraction even when npm exits 0.
//   5. Validation: node_modules holds exactly the package and npm's hidden lockfile; only regular files and
//      folders with one link each, all inside the package; the file set equals PAYLOAD-MANIFEST.json
//      exactly (case-sensitive), every path passes pathRules, every hash matches.
//   6. One rename moves the package to .versions/<version>/package/. A partial or invalid extraction is
//      never renamed, so it never appears as a stored version.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const semver = require('./semver');
const payload = require('./payloadManifest');

const PACKAGE_NAME = 'agentic-ai-testing-platform';
const INCOMING = '.incoming';
// An unreachable registry: with --offline nothing is fetched anyway; this makes any attempt fail fast.
const NO_REGISTRY = 'http://127.0.0.1:9/';

class ExtractError extends Error {
  constructor(message, code = 'EXTRACT_FAILED') { super(message); this.name = 'ExtractError'; this.code = code; }
}

const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

/** npm's CLI script, run with this Node. Null when it cannot be found. */
function findNpmCli(env = process.env) {
  const dir = path.dirname(process.execPath);
  const candidates = [
    env.npm_execpath && /npm-cli\.js$/.test(env.npm_execpath) ? env.npm_execpath : null,
    path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].filter(Boolean);
  return candidates.find((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } }) || null;
}

/** The store folder must be a real folder, never a link (§9.3.3). Created when absent. */
function ensureStore(storeDir) {
  fs.mkdirSync(storeDir, { recursive: true });
  for (const p of [storeDir, path.join(storeDir, INCOMING)]) {
    if (!fs.existsSync(p)) fs.mkdirSync(p);
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new ExtractError(`${p} is not a plain folder (a link or a file); nothing was extracted.`, 'STORE_INVALID');
  }
}

/** Deletes every leftover of an interrupted extraction. Returns the names removed. */
function cleanIncoming(storeDir) {
  const dir = path.join(storeDir, INCOMING);
  if (!fs.existsSync(dir)) return [];
  // An interrupted replacement of a damaged stored version (replace.js) keeps its journal, the set-aside copy and
  // the staged copy here until doctor --repair finishes it: never removed as leftovers.
  const names = fs.readdirSync(dir).filter((n) => !n.startsWith('replace-'));
  for (const n of names) fs.rmSync(path.join(dir, n), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  return names;
}

/** npm flags of §9.3.3, plus isolated user and global configuration. */
function npmArgs(tarball, incoming) {
  return [
    'install', tarball,
    `--prefix=${incoming}`, `--cache=${path.join(incoming, '.npm-cache')}`,
    `--userconfig=${path.join(incoming, '.npmrc-user')}`, `--globalconfig=${path.join(incoming, '.npmrc-global')}`,
    `--registry=${NO_REGISTRY}`,
    '--ignore-scripts', '--offline', '--no-update-notifier', '--no-bin-links',
    '--no-save', '--no-package-lock', '--no-audit', '--no-fund',
    '--omit=dev', '--omit=optional', '--omit=peer',
  ];
}

/** The environment for npm: this process's, without npm_config_* overrides. */
function npmEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !/^npm_config_/i.test(k)));
}

/** Validates an extracted package folder; returns its manifest or throws naming the problem. */
function validateExtracted(incoming, { packageName, version }) {
  const nm = path.join(incoming, 'node_modules');
  let names;
  try { names = fs.readdirSync(nm).sort(); } catch { throw new ExtractError('npm produced no node_modules folder.'); }
  const want = ['.package-lock.json', packageName].sort();
  if (JSON.stringify(names) !== JSON.stringify(want)) {
    throw new ExtractError(`node_modules must hold exactly ${want.join(' and ')}; found ${names.join(', ') || 'nothing'}.`);
  }
  const pkg = path.join(nm, packageName);
  const real = fs.realpathSync.native(pkg);
  // Links, junctions and hard-linked files are refused; every file must resolve inside the package.
  const walk = (dir, rel) => {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) throw new ExtractError(`${r} is a symbolic link or junction.`);
      if (st.isDirectory()) walk(abs, r);
      else if (st.isFile()) {
        if (st.nlink > 1) throw new ExtractError(`${r} has ${st.nlink} hard links.`);
        const rp = fs.realpathSync.native(abs);
        if (path.relative(real, rp).startsWith('..') || path.isAbsolute(path.relative(real, rp))) throw new ExtractError(`${r} resolves outside the package.`);
      } else throw new ExtractError(`${r} is not a regular file or folder.`);
    }
  };
  walk(pkg, '');

  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(pkg, payload.FILENAME), 'utf8')); } catch (err) {
    throw new ExtractError(`${payload.FILENAME} is missing or not JSON (${err.message}).`);
  }
  const shape = payload.validate(manifest);
  if (shape.length) throw new ExtractError(`${payload.FILENAME} is invalid: ${shape.join('; ')}`);
  if (manifest.name !== packageName) throw new ExtractError(`${payload.FILENAME} names package ${JSON.stringify(manifest.name)}, expected ${packageName}.`);
  if (version && manifest.version !== version) throw new ExtractError(`${payload.FILENAME} is for version ${manifest.version}, expected ${version}.`);
  let pj;
  try { pj = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')); } catch { throw new ExtractError('package.json is missing or not JSON.'); }
  if (pj.name !== packageName || pj.version !== manifest.version) throw new ExtractError(`package.json is ${pj.name}@${pj.version}; the manifest says ${manifest.name}@${manifest.version}.`);
  const v = payload.verify(pkg, manifest);
  if (!v.ok) throw new ExtractError(`The extracted files do not match ${payload.FILENAME}: ${payload.describe(v)}`);
  return { pkg, manifest };
}

/**
 * Extracts a verified release tarball into `<storeDir>/<version>/package/`.
 *
 * @param {object} o
 * @param {string} o.tarball            local .tgz
 * @param {string[]} o.expectedSha256   every published hash (SHA256SUMS, release.json); all must match
 * @param {string} o.storeDir           the tool folder's .versions/
 * @param {string} [o.version]          expected version (from release.json)
 * @param {string} [o.packageName]
 * @param {string} [o.npmCli]           npm-cli.js to use (default: the one beside this Node)
 * @param {Function} [o.spawn]          spawnSync stand-in (tests)
 * @returns {{version: string, dir: string, packageDir: string, files: number}}
 */
function extract({ tarball, expectedSha256, storeDir, version = null, packageName = PACKAGE_NAME, npmCli, spawn = spawnSync, env = process.env, finish = null, dest: destOverride = null } = {}) {
  if (!tarball || !storeDir) throw new ExtractError('extract requires a tarball and a storeDir.', 'INVALID_ARGUMENT');
  if (version !== null && !semver.valid(version)) throw new ExtractError(`Not a valid version: ${version}`, 'INVALID_ARGUMENT');
  const expected = (Array.isArray(expectedSha256) ? expectedSha256 : [expectedSha256]).filter((x) => x !== undefined && x !== null);
  if (!expected.length || !expected.every((h) => /^[0-9a-f]{64}$/.test(h))) {
    throw new ExtractError('At least one published SHA-256 (from SHA256SUMS and release.json) is required; nothing was extracted.', 'INVALID_ARGUMENT');
  }

  // 1. Never pass an unverified file to npm.
  let actual;
  try { actual = sha256File(tarball); } catch (err) { throw new ExtractError(`Cannot read ${tarball}: ${err.message}`, 'TARBALL_UNREADABLE'); }
  const bad = expected.filter((h) => h !== actual);
  if (bad.length) throw new ExtractError(`${path.basename(tarball)} has SHA-256 ${actual}, which does not match the published value ${bad[0]}. The file was not extracted.`, 'CHECKSUM_MISMATCH');

  const cli = npmCli || findNpmCli(env);
  if (!cli || !fs.existsSync(cli)) {
    throw new ExtractError(`npm was not found beside Node.js (${process.execPath}). Install Node.js with npm, then retry. Nothing was extracted; no other extractor is used.`, 'NPM_MISSING');
  }

  // 2. Store and leftovers.
  ensureStore(storeDir);
  cleanIncoming(storeDir);

  const incoming = fs.mkdtempSync(path.join(storeDir, INCOMING, 'x-'));
  try {
    for (const f of ['.npmrc-user', '.npmrc-global']) fs.writeFileSync(path.join(incoming, f), '');
    // 3. npm, argument array, no shell, from outside the tool folder.
    const r = spawn(process.execPath, [cli, ...npmArgs(path.resolve(tarball), incoming)], {
      cwd: os.tmpdir(), encoding: 'utf8', windowsHide: true, shell: false, env: npmEnv(env), timeout: 600000,
    });
    if (r.error) throw new ExtractError(`npm could not be started: ${r.error.message}`, r.error.code === 'ENOENT' ? 'NPM_MISSING' : 'EXTRACT_FAILED');
    const out = `${r.stdout || ''}\n${r.stderr || ''}`;
    // 4. A tar warning means npm skipped or altered an entry; the exit code does not report it.
    const warn = out.split(/\r?\n/).find((l) => /\bwarn\b.*\btar\b|TAR_ENTRY|TAR_BAD_ARCHIVE|TAR_ABORT/i.test(l));
    if (warn) throw new ExtractError(`npm reported an unsafe or damaged archive entry: ${warn.trim()}`, 'UNSAFE_ARCHIVE');
    if (r.status !== 0) {
      const first = out.split(/\r?\n/).filter((l) => /err/i.test(l)).slice(0, 3).join(' | ');
      throw new ExtractError(`npm could not extract the tarball (exit ${r.status}): ${first || out.trim().slice(0, 300)}`);
    }

    // 5. Independent validation.
    const { pkg, manifest } = validateExtracted(incoming, { packageName, version });

    // 6. The complete version folder (package plus what `finish` writes beside it: release.json, .verified) is
    //    assembled inside .incoming/, then appears in the store by one rename. A process killed at any point
    //    before that rename leaves only a leftover in .incoming/, never a half-written stored version.
    const dest = destOverride || path.join(storeDir, manifest.version);
    if (fs.existsSync(dest)) throw new ExtractError(`${dest} already exists; a stored version is never overwritten.`, 'VERSION_EXISTS');
    const staged = path.join(incoming, 'version');
    fs.mkdirSync(staged);
    fs.renameSync(pkg, path.join(staged, 'package'));
    if (finish) finish(staged, path.join(staged, 'package'));
    try { renameRetry(staged, dest); } catch (err) {
      throw new ExtractError(`Could not move the package into ${dest}: ${err.message}`);
    }
    return { version: manifest.version, dir: dest, packageDir: path.join(dest, 'package'), files: manifest.files.length };
  } finally {
    fs.rmSync(incoming, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/**
 * renameSync that waits out a transient Windows lock: a virus scanner or the search indexer briefly opens files
 * just written or moved, and a rename of their folder then fails with EBUSY/EPERM/EACCES. Up to ~5 s, then throws.
 */
function renameRetry(from, to) {
  for (let i = 0; ; i += 1) {
    try { fs.renameSync(from, to); return; } catch (err) {
      if (i >= 50 || !['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

module.exports = { renameRetry, PACKAGE_NAME, INCOMING, ExtractError, extract, cleanIncoming, findNpmCli, npmArgs, npmEnv, validateExtracted };
