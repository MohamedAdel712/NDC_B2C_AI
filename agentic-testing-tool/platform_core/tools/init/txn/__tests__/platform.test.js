// Reparse-point gate (txn/platform.js). The status is read as an attribute NUMBER, never as message
// text: build 22621 printed fsutil's "not a reparse point" without its "Error 4390" code and every
// install was refused (review of 5590f22, finding 1); a localized Windows prints neither (finding 2).
// The mocked tests run on any OS; the last two use real Windows PowerShell.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { reparseStatus, isReparsePoint, checkAnchors } = require('../platform');

const WIN = process.platform === 'win32';
// The module caches answers per path, so each test uses its own root.
const root = () => path.join(os.tmpdir(), `atp-rp-${crypto.randomBytes(6).toString('hex')}`);

/** A stand-in for execFileSync that answers the attribute script from a path → attributes table. */
function fakePowerShell(attrsFor) {
  const calls = [];
  const exec = (exe, args, opts) => {
    calls.push({ exe, args, opts });
    const paths = opts.env.ATP_REPARSE_PATHS.split('\n');
    return `${paths.map((p, i) => `${i}\t${attrsFor(p)}`).join('\r\n')}\r\n`;
  };
  return { exec, calls };
}

test('directory attributes (0x10) mean "not a reparse point"; 0x400 set means it is', () => {
  const r = root();
  const plain = path.join(r, 'plain');
  const link = path.join(r, 'link');
  const { exec } = fakePowerShell((p) => (p === link ? 0x410 : 0x10));
  const { status, error } = reparseStatus([plain, link], { exec });
  assert.strictEqual(status.get(plain), false);
  assert.strictEqual(status.get(link), true);
  assert.strictEqual(error, null);
});

test('paths reach PowerShell through the environment, never the command text', () => {
  const r = root();
  const odd = path.join(r, "it's $(evil) ‘quoted’");
  const { exec, calls } = fakePowerShell(() => 0x10);
  reparseStatus([odd], { exec });
  assert.strictEqual(calls.length, 1);
  assert.ok(calls[0].exe.toLowerCase().endsWith('powershell.exe'));
  assert.ok(!calls[0].args.some((a) => a.includes(odd)), 'path must not be in the arguments');
  assert.strictEqual(calls[0].opts.env.ATP_REPARSE_PATHS, odd);
});

test('an unreadable path stays unknown (null), and the error carries the output', () => {
  const r = root();
  const p = path.join(r, 'gone');
  const { exec } = fakePowerShell(() => -1);
  const { status, error } = reparseStatus([p], { exec });
  assert.strictEqual(status.get(p), null);
  assert.match(error, /could not read the attributes/);
});

test('message text is never trusted: fsutil is not run, and prose output is unknown, not "false"', () => {
  for (const text of [
    'Error 4390: The file or directory is not a reparse point.',
    'Error:  The file or directory is not a reparse point.',
    'Fehler:  Die Datei oder das Verzeichnis ist kein Analysepunkt.',
  ]) {
    const p = path.join(root(), 'x');
    const exes = [];
    const { status } = reparseStatus([p], { exec: (exe) => { exes.push(exe); return `${text}\r\n`; } });
    assert.strictEqual(status.get(p), null, text);
    assert.deepStrictEqual(exes.map((e) => path.basename(e).toLowerCase()), ['powershell.exe']);
  }
});

test('an answer for a different index, or a non-numeric one, is not taken for this path', () => {
  const r = root();
  const a = path.join(r, 'a');
  const b = path.join(r, 'b');
  const { status } = reparseStatus([a, b], { exec: () => '1\t16\r\n0\tReparsePoint\r\n7\t16\r\n' });
  assert.strictEqual(status.get(a), null, 'line "0\\tReparsePoint" is not a number');
  assert.strictEqual(status.get(b), false);
});

test('a failing PowerShell (blocked by policy, missing) is unknown, with exit status and output in the error', () => {
  const p = path.join(root(), 'x');
  const exec = () => { const e = new Error('spawn failed'); e.status = 1; e.stderr = 'execution of scripts is disabled on this system\r\n'; throw e; };
  const { status, error } = reparseStatus([p], { exec });
  assert.strictEqual(status.get(p), null);
  assert.match(error, /exit 1: execution of scripts is disabled/);
});

test('known answers are cached; unknown ones are asked again', () => {
  const r = root();
  const p = path.join(r, 'a');
  const { exec, calls } = fakePowerShell(() => 0x10);
  assert.strictEqual(isReparsePoint(p, { exec }), false);
  assert.strictEqual(isReparsePoint(p, { exec }), false);
  assert.strictEqual(calls.length, 1);
  const q = path.join(r, 'b');
  const bad = { exec: () => '' };
  assert.strictEqual(isReparsePoint(q, bad), null);
  const again = fakePowerShell(() => 0x10);
  assert.strictEqual(isReparsePoint(q, again), false, 'an unknown answer was not cached');
});

/** Every path under `r` is a directory unless `errors` names an lstat error code for it. */
function fakeFs(r, errors = {}) {
  return {
    lstatSync(p) {
      const code = errors[p] || ((!p.startsWith(r) && !r.startsWith(p)) ? 'ENOENT' : null);
      if (code) { const e = new Error(code); e.code = code; throw e; }
      return { isSymbolicLink: () => false, isDirectory: () => true, dev: 7n };
    },
  };
}

test('checkAnchors reports the first problem walking down, as the directory-by-directory walk did', () => {
  const r = root();
  const a = path.join(r, 'a');
  const deep = path.join(a, 'b', 'c');
  // A reparse point above an unreadable directory: only the reparse point is reported.
  let { exec } = fakePowerShell((p) => (p === a ? 0x410 : 0x10));
  assert.deepStrictEqual(checkAnchors([path.join(deep, 'd')], { fs: fakeFs(r, { [deep]: 'EACCES' }), exec }), [
    `${a} is a reparse point (e.g. a cloud-sync placeholder or mount point)`,
  ]);
  // No reparse point: the unreadable directory is reported.
  const r2 = root();
  const deep2 = path.join(r2, 'a', 'b', 'c');
  ({ exec } = fakePowerShell(() => 0x10));
  assert.deepStrictEqual(checkAnchors([path.join(deep2, 'd')], { fs: fakeFs(r2, { [deep2]: 'EACCES' }), exec }), [`${deep2}: EACCES`]);
});

test('anchors that share directories ask for each directory once, and each anchor reports its own problem', () => {
  const r = root();
  const proj = path.join(r, 'proj');
  const tool = path.join(proj, 'tool');
  const other = path.join(proj, 'other');
  const { exec, calls } = fakePowerShell((p) => (p === other ? 0x410 : 0x10));
  const reasons = checkAnchors([tool, path.join(other, 'x'), proj], { fs: fakeFs(r), exec });
  assert.strictEqual(calls.length, 1);
  const asked = calls[0].opts.env.ATP_REPARSE_PATHS.split('\n');
  assert.strictEqual(asked.length, new Set(asked).size, 'no directory asked twice');
  assert.deepStrictEqual(reasons, [`${other} is a reparse point (e.g. a cloud-sync placeholder or mount point)`]);
});

test('checkAnchors asks once for every directory of every anchor', () => {
  const r = root();
  const { exec, calls } = fakePowerShell(() => 0x10);
  const reasons = checkAnchors([path.join(r, 'proj', 'tool'), path.join(r, 'proj')], { fs: fakeFs(r), exec });
  assert.deepStrictEqual(reasons, []);
  assert.strictEqual(calls.length, 1);
});

test('checkAnchors names the reparse point', () => {
  const r = root();
  const mount = path.join(r, 'proj');
  const { exec } = fakePowerShell((p) => (p === mount ? 0x410 : 0x10));
  const reasons = checkAnchors([path.join(mount, 'tool')], { fs: fakeFs(r), exec });
  assert.strictEqual(reasons.length, 1);
  assert.match(reasons[0], /is a reparse point/);
  assert.ok(reasons[0].startsWith(mount));
});

test('an undetermined status refuses with its cause: exit status and tool output (finding 3)', () => {
  const r = root();
  const exec = () => { const e = new Error('x'); e.status = 5; e.stderr = 'Access is denied.'; throw e; };
  const reasons = checkAnchors([path.join(r, 'proj')], { fs: fakeFs(r), exec });
  assert.strictEqual(reasons.length, 1);
  assert.match(reasons[0], /reparse-point status could not be determined \(PowerShell attribute query failed \(exit 5: Access is denied\.\)\)/);
});

test('real Windows: an ordinary folder is not a reparse point; a junction is', { skip: !WIN && 'Windows-only' }, (t) => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-rp-real-'));
  t.after(() => fs.rmSync(r, { recursive: true, force: true }));
  const dir = path.join(r, 'plain ‘quoted’ é');
  fs.mkdirSync(dir);
  const junction = path.join(r, 'junction');
  fs.symlinkSync(dir, junction, 'junction');
  const { status, error } = reparseStatus([dir, junction]);
  assert.strictEqual(error, null);
  assert.strictEqual(status.get(dir), false);
  assert.strictEqual(status.get(junction), true);
});

test('real Windows: checkAnchors passes for an ordinary temp folder', { skip: !WIN && 'Windows-only' }, (t) => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-rp-anchor-'));
  t.after(() => fs.rmSync(r, { recursive: true, force: true }));
  fs.mkdirSync(path.join(r, 'tool'));
  // %TEMP% may itself sit under a redirected or synced folder on some machines; only "undetermined" is a bug here.
  const reasons = checkAnchors([path.join(r, 'tool'), r]);
  assert.ok(!reasons.some((x) => /could not be determined/.test(x)), reasons.join('\n'));
});
