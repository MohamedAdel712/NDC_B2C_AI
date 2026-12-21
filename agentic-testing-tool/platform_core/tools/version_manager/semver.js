// SemVer 2.0.0 parsing, ordering and ranges (ARCHITECTURE.md §3.3). Node has no built-in semver and the
// platform takes no runtime dependency, so this is the small subset the platform needs:
//   - versions MAJOR.MINOR.PATCH[-PRERELEASE]; build metadata (`+…`) is not used by this project and is
//     refused, so two different strings never denote "the same" version;
//   - ordering per SemVer §11, including pre-release identifiers;
//   - ranges: comparators `>=`, `>`, `<=`, `<`, `=` (or a bare version), joined by spaces (AND).
// A comparator compares by plain SemVer order, with one exception: `<X.Y.Z` (no pre-release) also excludes
// the pre-releases of X.Y.Z itself, so `<4.0.0` never admits `4.0.0-rc.1`. No `^`/`~`/`||`.

'use strict';

class SemverError extends Error {
  constructor(message) { super(message); this.name = 'SemverError'; this.code = 'INVALID_VERSION'; }
}

const NUM = '0|[1-9]\\d*';
const IDENT = `(?:${NUM}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const VERSION_RE = new RegExp(`^(${NUM})\\.(${NUM})\\.(${NUM})(?:-(${IDENT}(?:\\.${IDENT})*))?$`);

/** Parses a version; throws SemverError when it is not a valid MAJOR.MINOR.PATCH[-PRERELEASE]. */
function parse(v) {
  if (typeof v !== 'string') throw new SemverError(`Not a version: ${JSON.stringify(v)}`);
  const m = VERSION_RE.exec(v);
  if (!m) throw new SemverError(`Not a valid version (MAJOR.MINOR.PATCH[-PRERELEASE]): ${JSON.stringify(v)}`);
  const nums = [m[1], m[2], m[3]].map(Number);
  if (!nums.every(Number.isSafeInteger)) throw new SemverError(`Version number too large: ${v}`);
  return { major: nums[0], minor: nums[1], patch: nums[2], prerelease: m[4] ? m[4].split('.') : [], raw: v };
}

function valid(v) {
  try { parse(v); return true; } catch { return false; }
}

function compareIdent(a, b) {
  const an = /^\d+$/.test(a);
  const bn = /^\d+$/.test(b);
  // Numeric identifiers have no leading zeros, so the longer is larger, and equal lengths compare as text. This
  // stays exact beyond Number.MAX_SAFE_INTEGER.
  if (an && bn) return Math.sign(a.length - b.length) || (a < b ? -1 : a > b ? 1 : 0);
  if (an) return -1; // numeric identifiers have lower precedence than alphanumeric ones
  if (bn) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** -1, 0 or 1. */
function compare(a, b) {
  const x = typeof a === 'string' ? parse(a) : a;
  const y = typeof b === 'string' ? parse(b) : b;
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  if (!x.prerelease.length || !y.prerelease.length) {
    return x.prerelease.length === y.prerelease.length ? 0 : (x.prerelease.length ? -1 : 1);
  }
  for (let i = 0; i < Math.max(x.prerelease.length, y.prerelease.length); i += 1) {
    if (i >= x.prerelease.length) return -1;
    if (i >= y.prerelease.length) return 1;
    const c = compareIdent(x.prerelease[i], y.prerelease[i]);
    if (c) return c;
  }
  return 0;
}

const COMPARATOR_RE = /^(>=|<=|>|<|=)?(.+)$/;

/** Parses a range into comparators; throws SemverError on anything outside the supported subset. */
function parseRange(range) {
  if (typeof range !== 'string' || !range.trim()) throw new SemverError(`Not a range: ${JSON.stringify(range)}`);
  return range.trim().split(/\s+/).map((part) => {
    const m = COMPARATOR_RE.exec(part);
    if (!m || !valid(m[2])) throw new SemverError(`Unsupported range comparator ${JSON.stringify(part)} in ${JSON.stringify(range)} (use >=, >, <=, <, = and spaces)`);
    return { op: m[1] || '=', version: parse(m[2]) };
  });
}

/** True when `version` satisfies every comparator of `range`. */
function satisfies(version, range) {
  const v = parse(version);
  return parseRange(range).every(({ op, version: r }) => {
    const c = compare(v, r);
    switch (op) {
      case '>=': return c >= 0;
      case '>': return c > 0;
      case '<=': return c <= 0;
      // `<4.0.0` is an upper bound on MAJOR 4: its pre-releases belong to 4.0.0, not below it.
      case '<': return c < 0 && !(v.prerelease.length && !r.prerelease.length && v.major === r.major && v.minor === r.minor && v.patch === r.patch);
      default: return c === 0;
    }
  });
}

module.exports = { SemverError, parse, valid, compare, parseRange, satisfies };
