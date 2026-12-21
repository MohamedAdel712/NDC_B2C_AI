'use strict';

// A small, dependency-free glob matcher for source paths (always forward-slash, always relative).
//   **  any number of path segments      *  anything inside one segment      ?  one character

const { KnowledgeSourceError } = require('./errors');

const cache = new Map();

function globToRegExp(glob) {
  if (cache.has(glob)) return cache.get(glob);
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i += 1;
        if (glob[i + 1] === '/') { i += 1; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const out = new RegExp(`^${re}$`, 'i');
  cache.set(glob, out);
  return out;
}

const matchesAny = (rel, globs) => (globs || []).some((g) => globToRegExp(g).test(rel));

/**
 * Refuses a path or glob that could leave the source tree: absolute, drive-qualified, backslashed,
 * containing a `..` or `.` segment, a NUL, or anything under a `.git` folder.
 */
function assertSafeRelative(p, what) {
  const s = String(p ?? '');
  const bad = !s || s.length > 300 || s.includes('\\') || s.includes('\0') || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.startsWith('~')
    || s.split('/').some((seg) => seg === '..' || seg === '.' || seg === '' || seg.replace(/[. ]+$/, '').toLowerCase() === '.git');
  if (bad) throw new KnowledgeSourceError(`${what} must be a relative forward-slash path inside the source, without "..", "." or ".git" segments.`, 'PATH_NOT_ALLOWED');
  return s;
}

const DOCUMENT_EXTENSIONS = Object.freeze(['.md', '.markdown']);

/** Is this source-relative path a document the approved definition allows? Exclude always wins. */
function isAllowedDocument(definition, rel) {
  const p = String(rel ?? '');
  const dot = p.lastIndexOf('.');
  if (dot < 0 || !DOCUMENT_EXTENSIONS.includes(p.slice(dot).toLowerCase())) return false;
  if (p.split('/').some((s) => s === '..' || s === '.' || s === '' || s.toLowerCase() === '.git')) return false;
  return matchesAny(p, definition.include) && !matchesAny(p, definition.exclude);
}

module.exports = { globToRegExp, matchesAny, assertSafeRelative, isAllowedDocument, DOCUMENT_EXTENSIONS };
