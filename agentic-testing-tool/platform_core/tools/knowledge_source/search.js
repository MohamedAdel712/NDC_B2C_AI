'use strict';

// Keyword and metadata retrieval over the generic index. No embeddings, no external service.
//
// A section scores on: an exact identifier, a tagged entity, its heading, the document title, the path,
// and how often a term appears in its text.
//
//   - An exact identifier match is the strongest signal and is never reduced.
//   - Every other signal is reduced for a very long section (a long list mentions everything) and slightly
//     for a document the source marks as generated.
//   - Ties are broken the same way every time: hand-written before generated, shorter section first,
//     then path, then line.
//
// Two modes. "all" (search): a section that matches more of the query terms always ranks above one that
// matches fewer. "any" (context): the terms are alternative names for the same thing, so only the score counts.

const { matchesAny } = require('./glob');

const tokensOf = (s) => (String(s ?? '').toLowerCase().match(/[a-z0-9][a-z0-9_.-]*[a-z0-9]|[a-z0-9]/g) || []).filter((t) => t.length >= 2);
const WEIGHT = Object.freeze({ identifier: 10, entity: 6, heading: 4, title: 2, path: 1, body: 1, bodyCap: 5 });
const LONG_SECTION_LINES = 120;   // sections up to this length are not reduced
const MIN_LENGTH_FACTOR = 0.2;    // the most a very long section is reduced to
const GENERATED_FACTOR = 0.85;    // applied to a generated document's non-identifier score

const isWordChar = (c) => c !== undefined && /[a-z0-9]/.test(c);

/** Does `haystack` (already lower-case) contain `needle` as a whole word or phrase? */
function hasWord(haystack, needle) {
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + 1)) {
    if (!isWordChar(haystack[i - 1]) && !isWordChar(haystack[i + needle.length])) return true;
  }
  return false;
}

function countOccurrences(haystack, needle) {
  let n = 0;
  for (let i = haystack.indexOf(needle); i !== -1 && n < WEIGHT.bodyCap; i = haystack.indexOf(needle, i + needle.length)) n += 1;
  return n;
}

const lengthFactor = (lines) => (lines <= LONG_SECTION_LINES ? 1 : Math.max(MIN_LENGTH_FACTOR, LONG_SECTION_LINES / lines));

/**
 * The line of the section that holds the most query terms, as an absolute line number. Body lines are preferred:
 * the heading (line 0 of a headed section) is returned only when no body line holds any term, because evidence
 * lives in the body and a heading match alone cannot be narrowed to an evidence unit.
 */
function bestLine(sectionLines, start, terms, headed = true) {
  let best = null;
  let bestCount = 0;
  for (let i = headed ? 1 : 0; i < sectionLines.length; i += 1) {
    const lower = sectionLines[i].toLowerCase();
    let c = 0;
    for (const t of terms) if (lower.includes(t)) c += 1;
    if (c > bestCount) { bestCount = c; best = start + i; }
  }
  if (best === null && headed && sectionLines.length && terms.some((t) => sectionLines[0].toLowerCase().includes(t))) best = start;
  return best;
}

/**
 * Every body line of the section that holds a query term, best first: most distinct terms, then earlier line.
 * The first entry is the line bestLine returns, so a caller that wants one unit sees the same one as before.
 * Used only when more than one unit per section is asked for.
 */
function rankedLines(sectionLines, start, terms, headed = true) {
  const out = [];
  for (let i = headed ? 1 : 0; i < sectionLines.length; i += 1) {
    const lower = sectionLines[i].toLowerCase();
    let c = 0;
    for (const t of terms) if (lower.includes(t)) c += 1;
    if (c > 0) out.push({ line: start + i, count: c });
  }
  out.sort((a, b) => b.count - a.count || a.line - b.line);
  return out.map((x) => x.line);
}

/**
 * @param {object} index            the cached index
 * @param {object} query
 *   terms            words, phrases or identifiers to look for
 *   mode             "all" (default) or "any"
 *   boostEntities    entity names; a section tagged with one scores as an entity match (context)
 *   weights          overrides for WEIGHT (context raises the title weight)
 *   path, entity, identifierKind, role, kind   metadata filters
 *   top              how many results (1-50, default 5)
 *   unitsPerSection  when > 1, each result also lists its best candidate lines (`lines`), so a caller can take several
 *                    evidence units from one section. Default 1: results are exactly what they were.
 * @param {(rel: string) => string} readText   reads a cached document (only for documents that pass the filters)
 * @returns {{doc, section, score, matched: string[], why: string[], text: string, line: number|null}[]}
 */
function searchIndex(index, query, readText) {
  const terms = [...new Set((query.terms || []).flatMap((t) => { const s = String(t).toLowerCase().trim(); return s ? [s] : []; }))];
  const boost = [...new Set((query.boostEntities || []).map((e) => String(e).toLowerCase()))];
  const W = { ...WEIGHT, ...(query.weights || {}) };
  const anyMode = query.mode === 'any';
  const top = Math.min(Math.max(Number.isInteger(query.top) ? query.top : 5, 1), 50);
  const entity = query.entity ? String(query.entity).toLowerCase() : null;
  const results = [];

  for (const doc of index.documents) {
    if (query.path && query.path.length && !matchesAny(doc.path, query.path)) continue;
    if (query.role && !doc.roles.includes(query.role)) continue;
    if (query.kind && doc.kind !== query.kind) continue;
    const titleLower = String(doc.title).toLowerCase();
    const pathLower = doc.path.toLowerCase();
    const kindFactor = doc.kind === 'generated' ? GENERATED_FACTOR : 1;
    let lines = null;

    for (const section of doc.sections) {
      const ids = section.identifiers || [];
      const ents = (section.entities || []).map((e) => e.toLowerCase());
      if (entity && !ents.includes(entity)) continue;
      if (query.identifierKind && !ids.some((i) => i.kind === query.identifierKind)) continue;

      if (lines === null) lines = readText(doc.path).replace(/\r\n?/g, '\n').split('\n');
      const sectionLines = lines.slice(section.start - 1, section.end);
      const bodyLower = sectionLines.join('\n').toLowerCase();
      const headingLower = String(section.heading).toLowerCase();

      let identifierScore = 0;
      let otherScore = 0;
      const matched = [];
      const why = [];
      for (const term of terms) {
        let s = 0;
        let idHit = 0;
        if (ids.some((i) => i.value.toLowerCase() === term)) { idHit = W.identifier; why.push(`identifier "${term}"`); }
        if (ents.includes(term)) { s += W.entity; why.push(`entity "${term}"`); }
        if (hasWord(headingLower, term)) { s += W.heading; why.push(`heading "${term}"`); }
        if (hasWord(titleLower, term)) { s += W.title; why.push(`title "${term}"`); }
        if (pathLower.includes(term)) s += W.path;
        // Repeats of an exactly matched identifier add nothing: the identifier already counted, and a long
        // list repeating it must not outrank a focused page that names it once.
        const n = idHit ? 0 : countOccurrences(bodyLower, term);
        if (n) { s += n * W.body; if (!why.some((w) => w.endsWith(`"${term}"`))) why.push(`text "${term}" x${n}`); }
        if (s > 0 || idHit > 0) { identifierScore += idHit; otherScore += s; matched.push(term); }
      }
      const tagged = boost.filter((e) => ents.includes(e));
      if (tagged.length) { otherScore += W.entity; why.push(`tagged ${tagged.map((e) => `"${e}"`).join(', ')}`); }
      if (terms.length && !matched.length) continue;
      if (!terms.length && boost.length && !tagged.length) continue;

      const length = section.end - section.start + 1;
      const score = Math.round((identifierScore + otherScore * lengthFactor(length) * kindFactor) * 1000) / 1000;
      const hit = { doc, section, score, matched, why, length, text: sectionLines.join('\n'), line: bestLine(sectionLines, section.start, terms, section.level > 0) };
      if (query.unitsPerSection > 1) hit.lines = rankedLines(sectionLines, section.start, terms, section.level > 0);
      results.push(hit);
    }
  }

  const authoredFirst = (r) => (r.doc.kind === 'generated' ? 1 : 0);
  results.sort((a, b) => (anyMode ? 0 : b.matched.length - a.matched.length)
    || b.score - a.score
    || authoredFirst(a) - authoredFirst(b)
    || a.length - b.length
    || (a.doc.path < b.doc.path ? -1 : a.doc.path > b.doc.path ? 1 : 0)
    || a.section.start - b.section.start);
  return results.slice(0, top); // sections never overlap, so no result repeats another's lines
}

module.exports = { searchIndex, rankedLines, tokensOf, hasWord, lengthFactor, WEIGHT, LONG_SECTION_LINES };
