// Platform and location gate (Phase 4, Windows-only support contract).
//
// Supported: Windows, a drive-letter path on a LOCAL FIXED NTFS volume, every transaction path on that
// one volume. Refused: UNC / \\?\ / \\.\ paths, mapped network drives, removable drives, subst or other
// unclassifiable letters, any filesystem other than NTFS, any symlink, junction or other reparse point
// on an anchor path. Linux and macOS are not target platforms and are refused.
//
// Classification uses two Windows tools, each started by absolute path with an argument array and no
// shell: %SystemRoot%\System32\fsutil.exe (drive type; no administrator rights needed) and Windows
// PowerShell `Get-Volume` (filesystem type). If either is missing, blocked by policy or fails, the
// location is UNCLASSIFIED and refused. Nothing here works around a security control.

'use strict';

const realFs = require('fs');
const path = require('path');
const { execFileSync: realExec } = require('child_process');

const cache = new Map();
const sys32 = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');

function run(exec, exe, args, timeout = 20000, extra = {}) {
  return exec(exe, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout, ...extra });
}

const powershell = () => path.join(sys32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** First line of a failed tool's output, for a refusal message a person can act on. */
function failureDetail(err) {
  const text = `${err.stderr || ''}\n${err.stdout || ''}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return `exit ${err.status ?? err.code ?? 'unknown'}${text ? `: ${text.slice(0, 200)}` : ''}`;
}

/** Drive type and filesystem of a drive letter, e.g. { type: 'Fixed', fs: 'NTFS' }. Cached per process. */
function classifyDrive(letter, { exec = realExec } = {}) {
  const key = letter.toUpperCase();
  if (cache.has(key)) return cache.get(key);
  const out = { letter: key, type: null, fs: null, errors: [] };
  try {
    const t = run(exec, path.join(sys32(), 'fsutil.exe'), ['fsinfo', 'drivetype', `${key}:`]);
    const m = /-\s*(.+?)\s*$/.exec(t.trim());
    out.type = m ? m[1] : null; // "Fixed Drive", "Remote/Network Drive", "Removable Drive", "No such Root Directory"
  } catch (err) { out.errors.push(`fsutil drivetype failed (${failureDetail(err)})`); }
  try {
    const v = run(exec, powershell(), ['-NoProfile', '-NonInteractive', '-Command', `$v = Get-Volume -DriveLetter ${key} -ErrorAction Stop; '{0}|{1}' -f $v.FileSystemType, $v.DriveType`], 60000).trim();
    const [fsType, driveType] = v.split('|');
    out.fs = fsType || null;
    out.volumeDriveType = driveType || null;
  } catch (err) { out.errors.push(`Get-Volume failed (${failureDetail(err)})`); }
  cache.set(key, out);
  return out;
}

// Reparse-point status is read as the FILE_ATTRIBUTE_REPARSE_POINT bit (0x400) of each path's
// attributes, through Windows PowerShell. The answer is a number, so it does not depend on the Windows
// display language or on how a Windows build words a message (fsutil's text did both: build 22621
// prints the "not a reparse point" message without its "Error 4390" code). Node's lstat cannot be used
// alone: it reports symlinks and junctions, not every reparse tag (cloud-sync placeholders, for one).
// Paths travel in an environment variable, never in the command text, so no path is ever parsed as
// PowerShell. One process answers every uncached path.
const FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
const REPARSE_SCRIPT = [
  '$i = 0',
  'foreach ($p in ($env:ATP_REPARSE_PATHS -split "`n")) {',
  '  try { $a = [int](Get-Item -LiteralPath $p -Force -ErrorAction Stop).Attributes } catch { $a = -1 }',
  '  "{0}`t{1}" -f $i, $a; $i++',
  '}',
].join('\n');
const reparseCache = new Map();

/**
 * Reparse-point status of each path: Map(path → true | false | null). Null means unknown; `error`
 * then says why, with the tool's exit status and output.
 */
function reparseStatus(paths, { exec = realExec } = {}) {
  const status = new Map();
  const todo = [];
  for (const p of paths) {
    const key = path.resolve(p).toLowerCase();
    if (reparseCache.has(key)) status.set(p, reparseCache.get(key));
    else todo.push(p);
  }
  if (!todo.length) return { status, error: null };
  let out = '';
  let error = null;
  try {
    out = run(exec, powershell(), ['-NoProfile', '-NonInteractive', '-Command', REPARSE_SCRIPT], 60000,
      { env: { ...process.env, ATP_REPARSE_PATHS: todo.join('\n') } });
  } catch (err) {
    error = `PowerShell attribute query failed (${failureDetail(err)})`;
  }
  const attrs = new Map();
  for (const line of `${out || ''}`.split(/\r?\n/)) {
    const m = /^(\d+)\t(-?\d+)$/.exec(line.trim());
    if (m) attrs.set(Number(m[1]), Number(m[2]));
  }
  todo.forEach((p, i) => {
    const a = attrs.get(i);
    const v = Number.isInteger(a) && a >= 0 ? (a & FILE_ATTRIBUTE_REPARSE_POINT) !== 0 : null;
    status.set(p, v);
    if (v !== null) reparseCache.set(path.resolve(p).toLowerCase(), v);
  });
  if (!error && todo.some((p) => status.get(p) === null)) {
    error = `PowerShell could not read the attributes (output: ${JSON.stringify(`${out || ''}`.trim().slice(0, 200))})`;
  }
  return { status, error };
}

/** True when `p` is a reparse point (any tag), false when it is not, null when unknown. */
function isReparsePoint(p, opts = {}) {
  return reparseStatus([p], opts).status.get(p);
}

/**
 * Checks every directory from the drive root down to each anchor for reparse points, and that all
 * anchors are on one volume. Returns reasons (empty when fine).
 */
function checkAnchors(anchors, { fs = realFs, exec = realExec } = {}) {
  const reasons = [];
  const devs = new Set();
  // Pass 1: walk each anchor with lstat. Pass 2 asks for every collected directory's reparse status
  // in one process, then reports in the same order a directory-by-directory walk would.
  const walks = anchors.map((anchor) => {
    const dirs = [];
    let stop = null;
    const abs = path.resolve(anchor);
    const { root } = path.parse(abs); // "C:\" on Windows, "/" elsewhere
    let cur = root;
    for (const part of abs.slice(root.length).split(path.sep).filter(Boolean)) {
      cur = path.join(cur, part);
      let st;
      try { st = fs.lstatSync(cur, { bigint: true }); } catch (err) { if (err.code !== 'ENOENT') stop = `${cur}: ${err.code}`; break; }
      if (st.isSymbolicLink()) { stop = `${cur} is a symlink or junction`; break; }
      if (!st.isDirectory()) { stop = `${cur} is not a directory`; break; }
      dirs.push({ cur, dev: String(st.dev) });
    }
    return { dirs, stop };
  });
  const { status, error } = reparseStatus([...new Set(walks.flatMap((w) => w.dirs.map((d) => d.cur)))], { exec });
  for (const { dirs, stop } of walks) {
    let blocked = false;
    for (const { cur, dev } of dirs) {
      const rp = status.get(cur);
      if (rp === true) { reasons.push(`${cur} is a reparse point (e.g. a cloud-sync placeholder or mount point)`); blocked = true; break; }
      if (rp !== false) {
        reasons.push(`${cur}: reparse-point status could not be determined${error ? ` (${error})` : ''}`);
        blocked = true;
        break;
      }
      devs.add(dev);
    }
    if (!blocked && stop) reasons.push(stop);
  }
  if (devs.size > 1) reasons.push('the tool folder and the project are on different volumes; every transaction path must be on one volume');
  return reasons;
}

function checkPlatform(dir, { fs = realFs, platform = process.platform, exec = realExec, anchors = [] } = {}) {
  const reasons = [];
  if (platform !== 'win32') {
    reasons.push(`platform "${platform}" is not a supported target (Windows only)`);
    return { ok: false, reasons };
  }
  const abs = path.resolve(dir);
  if (/^\\\\/.test(dir) || /^\\\\/.test(abs)) {
    reasons.push(`${dir} is a UNC or device path; only local drive-letter paths are supported`);
    return { ok: false, reasons };
  }
  const m = /^([A-Za-z]):\\/.exec(abs);
  if (!m) { reasons.push(`${abs} has no drive letter`); return { ok: false, reasons }; }
  const real = (() => { try { return fs.realpathSync.native(abs); } catch { return abs; } })();
  if (/^\\\\/.test(real) || real[0].toUpperCase() !== m[1].toUpperCase()) reasons.push(`${abs} resolves to ${real} (subst, mapped or redirected drive)`);
  const d = classifyDrive(m[1], { exec });
  if (d.type !== 'Fixed Drive') reasons.push(`drive ${d.letter}: is "${d.type || 'unclassified'}"; only local fixed drives are supported${d.errors.length ? ` (${d.errors.join('; ')})` : ''}`);
  if (d.fs !== 'NTFS') reasons.push(`drive ${d.letter}: filesystem is "${d.fs || 'unclassified'}"; only NTFS is supported${d.errors.length ? ` (${d.errors.join('; ')})` : ''}`);
  if (d.volumeDriveType && d.volumeDriveType !== 'Fixed') reasons.push(`drive ${d.letter}: volume drive type is ${d.volumeDriveType}`);
  if (!reasons.length && anchors.length) reasons.push(...checkAnchors(anchors, { fs, exec }));
  return { ok: reasons.length === 0, reasons, drive: d };
}

/**
 * Quiescence evidence: processes whose command line mentions the tool folder (pipeline tools, old or
 * new CLIs, editors started on it). Returns { ok, processes, error }. Unknown ⇒ ok:false.
 */
function scanProcesses(toolRoot, { exec = realExec, selfPid = process.pid } = {}) {
  try {
    const out = run(exec, powershell(), ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object { '{0}\t{1}\t{2}' -f $_.ProcessId, $_.ParentProcessId, $_.CommandLine }"], 60000);
    const needle = path.resolve(toolRoot).toLowerCase();
    const needle2 = needle.split(path.sep).join('/');
    const rows = out.split(/\r?\n/).map((l) => l.split('\t')).filter((r) => r.length >= 3);
    const ancestors = new Set([String(selfPid)]);
    // Exclude this process and its own ancestors (the shell that started it).
    const byPid = new Map(rows.map((r) => [r[0], r[1]]));
    let p = String(selfPid);
    for (let i = 0; i < 16 && byPid.has(p); i += 1) { p = byPid.get(p); ancestors.add(p); }
    const hits = rows.filter((r) => !ancestors.has(r[0]) && r[2] && (r[2].toLowerCase().includes(needle) || r[2].toLowerCase().includes(needle2)));
    return { ok: hits.length === 0, processes: hits.map((r) => ({ pid: Number(r[0]), commandLine: r[2] })) };
  } catch (err) {
    return { ok: false, processes: [], error: `process scan failed (${err.status ?? err.code}); quiescence cannot be established` };
  }
}

module.exports = { checkPlatform, classifyDrive, isReparsePoint, reparseStatus, checkAnchors, scanProcesses };
