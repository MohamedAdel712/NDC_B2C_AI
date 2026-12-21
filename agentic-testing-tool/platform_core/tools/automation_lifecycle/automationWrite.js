// Add-only writes into the Automation Root.
//
// Generation (Stage 4A) may CREATE files inside the configured Automation Root and nothing else:
//   - never outside the root (the Tool Root, module data, any legacy folder);
//   - never over an existing file (the file is opened with the exclusive-create flag, so even a race
//     cannot overwrite);
//   - never through `..`, an absolute path, or a symlink/junction that leaves the root;
//   - never deleting anything.
// Changing an existing automation file is Self-Healing's job, under its own Safety Gate and an explicit,
// approved patch (run_manager/repairGovernance.js) — not generation's.

const fs = require('fs');
const path = require('path');

class AutomationWriteError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'AutomationWriteError';
    this.code = code;
  }
}

const toPosix = (p) => String(p).split(path.sep).join('/');

/** Real path of `abs`, or of its deepest existing ancestor with the rest appended (never throws). */
function realPathOf(abs, fsImpl = fs) {
  let cur = abs;
  const rest = [];
  for (;;) {
    try {
      return path.join(fsImpl.realpathSync.native(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

function isInside(base, abs) {
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = path.relative(norm(base), norm(abs));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// Windows reserved device names: a file named `PRN.java` or `nul` opens a device, not a file. Checked on every
// platform (an Automation Root is shared across developers on different operating systems).
const RESERVED_DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)$/i;
// Characters Windows refuses in a file name, plus control characters.
const INVALID_CHARS = /[<>"|?*\u0000-\u001f]/; // eslint-disable-line no-control-regex

/**
 * Why a RELATIVE path's form is unsafe on any supported platform, or null. Covers what `..`/absolute checks miss:
 *   - `:` anywhere — a drive letter (`C:x`) or an NTFS alternate data stream (`pom.xml:evil`, `x::$DATA`), which
 *     would attach data to an EXISTING file while the file itself still "does not exist" as a new path;
 *   - reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`), with or without an extension;
 *   - a segment ending in `.` or space (Windows strips them, so `pom.xml.` aliases `pom.xml`);
 *   - 8.3 short-name aliases (`POM~1.XML` can name an existing long file);
 *   - characters Windows refuses (`< > " | ? *`, control characters), empty and `.` segments.
 * @returns {string|null}
 */
function unsafePathReason(rel) {
  const posix = String(rel).replace(/\\/g, '/');
  if (posix.includes(':')) return 'contains ":" (a drive or Windows alternate data stream syntax) — refused on every platform';
  for (const seg of posix.split('/')) {
    if (seg === '' || seg === '.') return 'has an empty or "." path segment';
    if (INVALID_CHARS.test(seg)) return `segment "${seg}" contains a character that is invalid in a Windows file name`;
    if (/[. ]$/.test(seg)) return `segment "${seg}" ends with "." or a space (Windows strips it, so it can alias another file)`;
    if (RESERVED_DEVICE.test(seg.split('.')[0].trim())) return `segment "${seg}" is a reserved Windows device name`;
    if (/~\d/.test(seg)) return `segment "${seg}" looks like an 8.3 short-name alias, which can name an existing file`;
  }
  return null;
}

/**
 * Why `rel` may not be created under `automationRoot`, or null when it may.
 * @returns {string|null}
 */
function refusalFor(automationRoot, rel, fsImpl = fs) {
  if (typeof rel !== 'string' || !rel.trim()) return 'empty path';
  if (rel.includes('\0')) return 'path contains a NUL byte';
  const posix = rel.replace(/\\/g, '/');
  if (path.isAbsolute(rel) || /^[a-z]:/i.test(posix) || posix.startsWith('/')) return 'absolute paths are refused — give a path relative to the Automation Root';
  if (posix.split('/').includes('..')) return 'a `..` segment would leave the Automation Root';
  const unsafe = unsafePathReason(posix);
  if (unsafe) return unsafe;
  const root = path.resolve(automationRoot);
  const abs = path.resolve(root, posix);
  if (!isInside(root, abs)) return 'resolves outside the Automation Root';
  if (!isInside(realPathOf(root, fsImpl), realPathOf(abs, fsImpl))) return 'resolves outside the Automation Root through a symbolic link or junction';
  let st = null;
  try { st = fsImpl.lstatSync(abs); } catch { /* does not exist — good */ }
  if (st) return 'already exists — generation is add-only and never overwrites; a change to an existing file is a Self-Healing repair under an approved patch';
  return null;
}

/**
 * Judges a set of intended creations without touching disk.
 * @returns {{ok: boolean, root: string, allowed: string[], refused: Array<{path: string, reason: string}>}}
 */
function planAddOnlyWrites(automationRoot, relPaths, opts = {}) {
  const fsImpl = opts.fs || fs;
  const seen = new Set();
  const allowed = [];
  const refused = [];
  for (const rel of relPaths) {
    const key = String(rel).replace(/\\/g, '/').toLowerCase();
    const why = seen.has(key) ? 'listed twice in the same plan' : refusalFor(automationRoot, rel, fsImpl);
    seen.add(key);
    if (why) refused.push({ path: String(rel), reason: why }); else allowed.push(String(rel).replace(/\\/g, '/'));
  }
  return { ok: refused.length === 0, root: toPosix(path.resolve(automationRoot)), allowed, refused };
}

/**
 * Creates one file under the Automation Root, exclusively. Throws instead of overwriting.
 *
 * Requires an approved Automation Placement Plan (placement.js) that lists `rel`, checked against `opts.current`
 * ({ root, rootId, standardsSha256 } — placement.currentBinding()). There is no plan-less mode.
 * @param {{plan: object, current: object, fs?: object}} opts
 * @returns {string} absolute path written
 */
function writeAddOnly(automationRoot, rel, content, opts = {}) {
  const fsImpl = opts.fs || fs;
  const unsafe = refusalFor(automationRoot, rel, fsImpl); // the path-form refusal is reported first, with its reason
  if (unsafe) throw new AutomationWriteError(`Refused to write ${rel}: ${unsafe}.`, 'WRITE_REFUSED');
  if (!opts.plan || !opts.current) {
    throw new AutomationWriteError(`Refused to write ${rel}: an approved Automation Placement Plan and the current root binding are required (placement-plan, placement-approve).`, 'PLACEMENT_PLAN_REQUIRED');
  }
  if (toPosix(path.resolve(opts.current.root)).toLowerCase() !== toPosix(path.resolve(automationRoot)).toLowerCase()) {
    throw new AutomationWriteError(`Refused to write ${rel}: the binding is for ${opts.current.root}, not ${automationRoot}.`, 'WRITE_REFUSED');
  }
  // eslint-disable-next-line global-require
  const bound = require('./placement').verifyApprovedPlan(opts.plan, opts.current, [rel]);
  if (!bound.ok) throw new AutomationWriteError(`Refused to write ${rel}: ${bound.refused[0].reason}.`, 'PLACEMENT_NOT_APPROVED');
  const why = refusalFor(automationRoot, rel, fsImpl);
  if (why) throw new AutomationWriteError(`Refused to write ${rel}: ${why}.`, 'WRITE_REFUSED');
  const abs = path.resolve(automationRoot, rel.replace(/\\/g, '/'));
  fsImpl.mkdirSync(path.dirname(abs), { recursive: true });
  try {
    fsImpl.writeFileSync(abs, content, { flag: 'wx' });
  } catch (err) {
    if (err && err.code === 'EEXIST') throw new AutomationWriteError(`Refused to write ${rel}: it already exists.`, 'WRITE_REFUSED');
    throw err;
  }
  return abs;
}

module.exports = { AutomationWriteError, refusalFor, unsafePathReason, planAddOnlyWrites, writeAddOnly };
