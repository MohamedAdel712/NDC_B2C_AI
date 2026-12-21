// Path rules for payload files (ARCHITECTURE.md §9.3.3 step 5). Shared by build-time verification and
// post-extraction validation, so a valid release can never fail them on a user's machine.
//
// A payload path is a relative POSIX path. Refused: empty, absolute, drive-letter or backslash paths,
// `.`/`..` or empty segments, control characters, `:` (an NTFS alternate data stream), a segment ending in
// `.` or space, and Windows reserved device names (CON, PRN, AUX, NUL, COM1–9, LPT1–9, also with an
// extension, case-insensitive). Two paths that differ only by case collide on Windows and macOS.

'use strict';

const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Problems with one relative payload path (empty when it is acceptable). */
function pathProblems(rel) {
  if (typeof rel !== 'string' || !rel) return ['empty path'];
  const out = [];
  if (rel.includes('\\')) out.push('contains a backslash');
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) out.push('is absolute');
  if (CONTROL.test(rel)) out.push('contains a control character');
  if (rel.includes(':')) out.push('contains ":" (alternate data stream on NTFS)');
  for (const seg of rel.split('/')) {
    if (!seg) { out.push('has an empty segment'); continue; }
    if (seg === '.' || seg === '..') { out.push(`has a "${seg}" segment`); continue; }
    if (/[. ]$/.test(seg)) out.push(`segment "${seg}" ends in a dot or space`);
    if (RESERVED.test(seg)) out.push(`segment "${seg}" is a Windows reserved name`);
  }
  return [...new Set(out)];
}

/** Groups of paths that differ only by case. */
function caseCollisions(paths) {
  const by = new Map();
  for (const p of paths) {
    const k = p.toLowerCase();
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(p);
  }
  return [...by.values()].filter((g) => g.length > 1);
}

/** Every problem in a list of payload paths, as "path: problem" strings. */
function checkPaths(paths) {
  const out = [];
  for (const p of paths) for (const why of pathProblems(p)) out.push(`${p}: ${why}`);
  for (const g of caseCollisions(paths)) out.push(`${g.join(', ')}: differ only by case`);
  return out;
}

module.exports = { pathProblems, caseCollisions, checkPaths };
