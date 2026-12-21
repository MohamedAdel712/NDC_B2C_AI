// Safe extraction (ARCHITECTURE.md §9.3) against the real npm beside this Node. Each malicious archive
// must be rejected with the entry named, leave nothing under .versions/<v>/ or .versions/.incoming/, and
// change nothing outside the store. Archives come from the test-only writer in tarWriter.js.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');

const { tgz } = require('./tarWriter');
const ex = require('../extract');
const pm = require('../payloadManifest');

const NAME = ex.PACKAGE_NAME;
const VERSION = '2.1.0';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const NPM = ex.findNpmCli();
const skip = !NPM && 'npm not found beside Node';

/** A package's good files (path → content) and its manifest entry. */
function goodFiles(extraPkg = {}) {
  return {
    'package.json': `${JSON.stringify({ name: NAME, version: VERSION, ...extraPkg })}\n`,
    'README.md': 'readme\r\n',
    'bin/agentic-testing.js': '#!/usr/bin/env node\r\nconsole.log(1);\r\n',
  };
}
function manifestFor(files) {
  return {
    schema: pm.SCHEMA, name: NAME, version: VERSION,
    files: Object.entries(files).map(([p, c]) => ({ path: p, sha256: sha(Buffer.from(c)), size: Buffer.byteLength(c) })).sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
}
/** Archive of the good files + manifest, plus `extra` entries (appended unless `before`). */
function archive({ files = goodFiles(), extra = [], manifest } = {}) {
  const m = manifest || manifestFor(files);
  const entries = [
    ...Object.entries(files).map(([p, c]) => ({ name: `package/${p}`, content: c })),
    { name: `package/${pm.FILENAME}`, content: JSON.stringify(m) },
    ...extra,
  ];
  return tgz(entries);
}

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-x-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const tool = path.join(root, 'tool');
  fs.mkdirSync(path.join(tool, 'platform_core'), { recursive: true });
  fs.writeFileSync(path.join(tool, 'platform_core', 'sentinel.txt'), 'untouched');
  const store = path.join(tool, '.versions');
  const snapshot = () => {
    const out = {};
    const walk = (d, r) => { for (const n of fs.readdirSync(d)) { if (r === '' && n === 'tool') continue; const a = path.join(d, n); const rr = r ? `${r}/${n}` : n; const st = fs.lstatSync(a); out[rr] = st.isDirectory() ? 'dir' : sha(fs.readFileSync(a)); if (st.isDirectory()) walk(a, rr); } };
    walk(root, '');
    walk(path.join(tool, 'platform_core'), 'tool/platform_core');
    return out;
  };
  return { root, tool, store, snapshot };
}

function run(sb, buf, opts = {}) {
  const tar = path.join(sb.root, `pkg-${crypto.randomBytes(3).toString('hex')}.tgz`);
  fs.writeFileSync(tar, buf);
  return ex.extract({ tarball: tar, expectedSha256: [sha(buf), sha(buf)], storeDir: sb.store, version: VERSION, ...opts });
}

function expectRejected(t, buf, why, opts) {
  const sb = sandbox(t);
  const before = sb.snapshot();
  assert.throws(() => run(sb, buf, opts), (e) => e.name === 'ExtractError' && why.test(e.message), `expected ${why}`);
  assert.ok(!fs.existsSync(path.join(sb.store, VERSION)), 'no stored version');
  assert.deepStrictEqual(fs.readdirSync(path.join(sb.store, ex.INCOMING)), [], '.incoming is empty');
  const after = sb.snapshot();
  for (const k of Object.keys(before)) if (!k.startsWith('pkg-')) assert.strictEqual(after[k], before[k], `${k} unchanged`);
  assert.deepStrictEqual(Object.keys(after).filter((k) => !(k in before) && !k.startsWith('pkg-')), [], 'nothing new outside the store');
}

test('a valid package extracts byte-identically into .versions/<v>/package/', { skip }, (t) => {
  const sb = sandbox(t);
  const files = goodFiles();
  const r = run(sb, archive({ files }));
  assert.strictEqual(r.version, VERSION);
  assert.strictEqual(r.packageDir, path.join(sb.store, VERSION, 'package'));
  for (const [p, c] of Object.entries(files)) assert.strictEqual(fs.readFileSync(path.join(r.packageDir, p), 'utf8'), c, `${p} identical (CRLF kept, no bin rewrite)`);
  assert.deepStrictEqual(fs.readdirSync(path.join(sb.store, ex.INCOMING)), []);
  assert.deepStrictEqual(fs.readdirSync(path.join(sb.store)).sort(), [ex.INCOMING, VERSION].sort());
  assert.throws(() => run(sb, archive({ files })), (e) => e.code === 'VERSION_EXISTS', 'a stored version is never overwritten');
});

test('a tarball whose SHA-256 does not match is never passed to npm', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-x-'));
  try {
    const tar = path.join(root, 'p.tgz');
    fs.writeFileSync(tar, 'not the release');
    let called = false;
    const spawn = () => { called = true; return { status: 0, stdout: '', stderr: '' }; };
    assert.throws(() => ex.extract({ tarball: tar, expectedSha256: ['a'.repeat(64)], storeDir: path.join(root, '.versions'), spawn, npmCli: __filename }), (e) => e.code === 'CHECKSUM_MISMATCH');
    assert.throws(() => ex.extract({ tarball: tar, expectedSha256: [sha(Buffer.from('not the release')), 'b'.repeat(64)], storeDir: path.join(root, '.versions'), spawn, npmCli: __filename }), (e) => e.code === 'CHECKSUM_MISMATCH', 'every published hash must match');
    assert.throws(() => ex.extract({ tarball: tar, expectedSha256: [], storeDir: path.join(root, '.versions'), spawn }), (e) => e.code === 'INVALID_ARGUMENT');
    assert.strictEqual(called, false);
    assert.ok(!fs.existsSync(path.join(root, '.versions')), 'nothing created');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('npm is run with an argument array, no shell, isolated config, no npm_config_* overrides', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-x-'));
  try {
    const tar = path.join(root, 'p.tgz');
    fs.writeFileSync(tar, 'x');
    let seen;
    const spawn = (exe, args, opts) => { seen = { exe, args, opts }; return { status: 1, stdout: '', stderr: 'npm error stop here' }; };
    assert.throws(() => ex.extract({ tarball: tar, expectedSha256: [sha(Buffer.from('x'))], storeDir: path.join(root, '.versions'), spawn, npmCli: __filename, env: { ...process.env, npm_config_ignore_scripts: 'false', NPM_CONFIG_REGISTRY: 'http://evil' } }), /npm could not extract/);
    assert.strictEqual(seen.exe, process.execPath);
    assert.strictEqual(seen.opts.shell, false);
    assert.strictEqual(seen.args[0], __filename);
    for (const f of ['--ignore-scripts', '--offline', '--no-update-notifier', '--no-bin-links', '--omit=peer', '--no-package-lock']) assert.ok(seen.args.includes(f), f);
    assert.ok(seen.args.some((a) => a.startsWith('--userconfig=')) && seen.args.some((a) => a.startsWith('--globalconfig=')));
    assert.ok(!Object.keys(seen.opts.env).some((k) => /^npm_config_/i.test(k)), 'npm_config_* removed');
    assert.ok(!path.relative(root, seen.opts.cwd).match(/^[^.]/) || seen.opts.cwd === os.tmpdir(), 'cwd outside the tool folder');
    assert.deepStrictEqual(fs.readdirSync(path.join(root, '.versions', ex.INCOMING)), [], 'incoming removed after failure');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('npm missing gives the documented message and extracts nothing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-x-'));
  try {
    const tar = path.join(root, 'p.tgz');
    fs.writeFileSync(tar, 'x');
    assert.throws(() => ex.extract({ tarball: tar, expectedSha256: [sha(Buffer.from('x'))], storeDir: path.join(root, '.versions'), npmCli: path.join(root, 'no-npm-cli.js') }), (e) => e.code === 'NPM_MISSING' && /npm was not found/.test(e.message));
    const enoent = () => ({ error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) });
    assert.throws(() => ex.extract({ tarball: tar, expectedSha256: [sha(Buffer.from('x'))], storeDir: path.join(root, '.versions'), npmCli: __filename, spawn: enoent }), (e) => e.code === 'NPM_MISSING');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('leftovers of an interrupted extraction are removed before anything else', { skip }, (t) => {
  const sb = sandbox(t);
  const left = path.join(sb.store, ex.INCOMING, 'x-dead');
  fs.mkdirSync(path.join(left, 'node_modules', NAME, 'deep'), { recursive: true });
  fs.writeFileSync(path.join(left, 'node_modules', NAME, 'deep', 'half.js'), 'partial');
  run(sb, archive());
  assert.deepStrictEqual(fs.readdirSync(path.join(sb.store, ex.INCOMING)), []);
  assert.ok(fs.existsSync(path.join(sb.store, VERSION, 'package', 'README.md')));
});

const MALICIOUS = [
  ['".." traversal entry (npm skips it with a tar warning, exit 0)', { extra: [{ name: 'package/../../evil.txt', content: 'x' }] }, /unsafe or damaged archive entry|evil/],
  ['absolute path entry', { extra: [{ name: '/abs.txt', content: 'x' }] }, /abs\.txt|unsafe/],
  ['drive-letter entry', { extra: [{ name: 'C:/drive.txt', content: 'x' }] }, /drive\.txt|unsafe/],
  ['entry outside package/', { extra: [{ name: 'other/x.txt', content: 'x' }] }, /x\.txt|other|unsafe/],
  ['write-through symlink', { extra: [{ name: 'package/wt', type: 'symlink', linkname: '..' }, { name: 'package/wt/escaped.txt', content: 'x' }] }, /wt|escaped|unsafe/],
  ['Windows reserved name CON', { extra: [{ name: 'package/CON', content: 'x' }] }, /CON|unsafe/],
  ['Windows reserved name aux.js', { extra: [{ name: 'package/aux.js', content: 'x' }] }, /aux\.js|unsafe/],
  ['trailing dot', { extra: [{ name: 'package/trailingdot.', content: 'x' }] }, /trailingdot|unsafe/],
  ['":" alternate data stream', { extra: [{ name: 'package/a:stream', content: 'x' }] }, /stream|unsafe/],
  ['case collision README.md / Readme.md', { extra: [{ name: 'package/Readme.md', content: 'other' }] }, /README\.md|Readme\.md|unsafe/],
  ['extra file not in the manifest', { extra: [{ name: 'package/extra.js', content: 'x' }] }, /not in the manifest: extra\.js/],
  ['changed byte', { manifest: { ...manifestFor(goodFiles()), files: manifestFor(goodFiles()).files.map((f) => (f.path === 'README.md' ? { ...f, sha256: 'f'.repeat(64) } : f)) } }, /changed: README\.md/],
  ['missing file', { manifest: { ...manifestFor(goodFiles()), files: [...manifestFor(goodFiles()).files, { path: 'gone.js', sha256: 'f'.repeat(64), size: 1 }] } }, /missing: gone\.js/],
  ['a dependency (offline: never fetched)', { files: goodFiles({ dependencies: { 'left-pad': '1.3.0' } }) }, /npm could not extract|ENOTCACHED|node_modules must hold exactly/],
  ['wrong package name', { files: { ...goodFiles(), 'package.json': `${JSON.stringify({ name: 'other-pkg', version: VERSION })}\n` } }, /node_modules must hold exactly|other-pkg/],
];

for (const [label, spec, why] of MALICIOUS) {
  test(`rejected: ${label}`, { skip }, (t) => expectRejected(t, archive(spec), why));
}

// npm (9–11) silently skips symlink and hard-link entries (ARCHITECTURE.md §9.3.1: "Not created"), with
// no warning and exit 0, so the extraction cannot tell they were in the archive. What matters is proven
// instead: no link is ever created, and what is stored is exactly the payload manifest.
for (const [label, entry] of [
  ['relative symlink', { name: 'package/link', type: 'symlink', linkname: '../../outside' }],
  ['absolute symlink', { name: 'package/alink', type: 'symlink', linkname: 'C:/Windows' }],
  ['hard link', { name: 'package/hl', type: 'link', linkname: 'package/README.md' }],
]) {
  test(`never created: ${label} (npm drops it; the stored tree equals the manifest)`, { skip }, (t) => {
    const sb = sandbox(t);
    const before = sb.snapshot();
    let r;
    try { r = run(sb, archive({ extra: [entry] })); } catch (err) {
      assert.strictEqual(err.name, 'ExtractError', 'a rejection is also acceptable');
      return;
    }
    const linkName = entry.name.split('/').pop();
    assert.ok(!fs.existsSync(path.join(r.packageDir, linkName)), `${linkName} was not created`);
    assert.ok(pm.verify(r.packageDir, JSON.parse(fs.readFileSync(path.join(r.packageDir, pm.FILENAME), 'utf8'))).ok);
    const after = sb.snapshot();
    for (const k of Object.keys(before)) if (!k.startsWith('pkg-')) assert.strictEqual(after[k], before[k], `${k} unchanged`);
  });
}

test('rejected: truncated archive', { skip }, (t) => {
  const buf = archive();
  expectRejected(t, buf.subarray(0, Math.floor(buf.length / 2)), /npm could not extract|unsafe or damaged/);
});

test('lifecycle scripts never run, even when the environment asks for them', { skip }, (t) => {
  const sb = sandbox(t);
  const marker = path.join(sb.root, 'SCRIPT-RAN');
  const cmd = `node -e "require('fs').writeFileSync(${JSON.stringify(marker).replace(/"/g, '\\"')},'x')"`;
  const files = goodFiles({ scripts: { preinstall: cmd, install: cmd, postinstall: cmd, prepare: cmd } });
  run(sb, archive({ files }), { env: { ...process.env, npm_config_ignore_scripts: 'false' } });
  assert.ok(!fs.existsSync(marker), 'no lifecycle script ran');
});

test('no network: an attempted fetch fails offline instead of reaching a registry', { skip }, (t) => {
  // A dependency forces npm to look for a package; with --offline and an unreachable registry it must
  // fail with ENOTCACHED, and npm's output must show no completed HTTP fetch.
  const sb = sandbox(t);
  const tar = path.join(sb.root, 'dep.tgz');
  const buf = archive({ files: goodFiles({ dependencies: { 'left-pad': '1.3.0' } }) });
  fs.writeFileSync(tar, buf);
  const incoming = fs.mkdtempSync(path.join(sb.root, 'in-'));
  for (const f of ['.npmrc-user', '.npmrc-global']) fs.writeFileSync(path.join(incoming, f), '');
  const r = spawnSync(process.execPath, [NPM, ...ex.npmArgs(tar, incoming), '--loglevel=http'], { cwd: os.tmpdir(), encoding: 'utf8', env: ex.npmEnv() });
  const out = `${r.stdout}\n${r.stderr}`;
  assert.notStrictEqual(r.status, 0);
  assert.match(out, /ENOTCACHED|offline/i);
  assert.doesNotMatch(out, /http fetch GET 200/);
});

test('the real package (npm pack of this repository) extracts byte-identically to the working tree', { skip, timeout: 300000 }, (t) => {
  const REPO = path.resolve(__dirname, '..', '..', '..', '..');
  const sb = sandbox(t);
  const dry = spawnSync(process.execPath, [NPM, 'pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: REPO, encoding: 'utf8', env: ex.npmEnv() });
  assert.strictEqual(dry.status, 0, dry.stderr);
  const files = JSON.parse(dry.stdout)[0].files.map((f) => f.path).filter((p) => p !== pm.FILENAME);
  // Stage exactly those files plus a generated manifest (Phase 2 will do this in prepack), then pack.
  const stage = path.join(sb.root, 'stage');
  for (const rel of files) {
    const d = path.join(stage, ...rel.split('/'));
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(path.join(REPO, ...rel.split('/')), d);
  }
  // files[] lists PAYLOAD-MANIFEST.json since Phase 2; an older package.json is given it in the staged
  // copy only, so package.json is compared with the staged copy, every other file with the working tree.
  const pj = require(path.join(REPO, 'package.json'));
  if (!pj.files.includes(pm.FILENAME)) fs.writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify({ ...pj, files: [...pj.files, pm.FILENAME] }, null, 2)}\n`);
  const manifest = pm.build({ root: stage, files, meta: { name: pj.name, version: pj.version } });
  fs.writeFileSync(path.join(stage, pm.FILENAME), JSON.stringify(manifest, null, 2));
  const pack = spawnSync(process.execPath, [NPM, 'pack', '--ignore-scripts', '--json', `--pack-destination=${sb.root}`], { cwd: stage, encoding: 'utf8', env: ex.npmEnv() });
  assert.strictEqual(pack.status, 0, pack.stderr);
  const tar = path.join(sb.root, JSON.parse(pack.stdout)[0].filename);
  const buf = fs.readFileSync(tar);
  const r = ex.extract({ tarball: tar, expectedSha256: [sha(buf)], storeDir: sb.store, version: pj.version });
  assert.strictEqual(r.files, files.length);
  const source = (rel) => (rel === 'package.json' ? path.join(stage, rel) : path.join(REPO, ...rel.split('/')));
  const differ = files.filter((rel) => sha(fs.readFileSync(path.join(r.packageDir, ...rel.split('/')))) !== sha(fs.readFileSync(source(rel))));
  assert.deepStrictEqual(differ, [], 'every file byte-identical to the working tree');
  t.diagnostic(`npm ${execFileSync(process.execPath, [NPM, '--version'], { encoding: 'utf8' }).trim()}: ${files.length}/${files.length} files identical`);
});
