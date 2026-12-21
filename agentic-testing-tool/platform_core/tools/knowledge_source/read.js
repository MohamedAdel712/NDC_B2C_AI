'use strict';

// Bounded evidence read: the exact lines of one cached document, so an agent can verify a cited statement
// without reading the cache folder itself.
//
// It reads only what search and context could already return — an indexed document of an approved source, from
// that source's existing local cache — and only a small line range of it. It never syncs, never writes, and
// never returns text the shared sensitive-content scan flags.
//
//   - the path is a plain source-relative path: no absolute path, no drive letter, no backslash, no "." or ".."
//     segment, and it must name a document the index holds (so metadata files and excluded folders are unreachable);
//   - the cache refuses a link or anything that resolves outside `docs/` (cache.readDocument);
//   - the document must still match the hash the index recorded, so a cache that was edited by hand is refused;
//   - the range is bounded in lines (refused when too wide, never silently cut) and in characters (cut at a whole
//     line, so the citation stays exact);
//   - the returned text, and a margin around it, is scanned; a hit withholds the text and returns the reference only;
//   - the citation, the classification and the freshness are the same ones a search item carries.

const { CONTENT_NOTICE, sensitiveKinds, safeLabel } = require('./evidence');
const { splitUnits, classifyUnit } = require('./evidenceUnits');
const { itemFreshness, sourceFreshness } = require('./freshness');
const { sha256 } = require('./markdownIndex');
const { KnowledgeSourceError } = require('./errors');

// Hard limits. A caller may ask for less (--max-lines, --max-chars); never for more.
const READ_LIMITS = Object.freeze({ defaultLines: 60, maxLines: 200, defaultChars: 4000, maxChars: 8000, margin: 400, unitsListed: 25 });

const bad = (message, code = 'INVALID_ARGUMENT') => new KnowledgeSourceError(message, code);

/** A plain relative path inside the source. Throws PATH_NOT_ALLOWED; never echoes the path it refused. */
function plainRelativePath(input) {
  if (typeof input !== 'string' || !input.trim()) throw bad('--path <document path> is required.');
  if (input.length > 512 || input.includes('\0')) throw bad('The document path is not allowed.', 'PATH_NOT_ALLOWED');
  if (input.includes('\\') || input.startsWith('/') || /^[A-Za-z]:/.test(input) || input.startsWith('//')) throw bad('Give a source-relative document path using "/". Absolute paths are refused.', 'PATH_NOT_ALLOWED');
  const segments = input.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) throw bad('A document path may not contain empty, "." or ".." segments.', 'PATH_NOT_ALLOWED');
  return input;
}

/** "34", "34-34" or "120-135" → {start, end}. Both are whole numbers >= 1 and end >= start. */
function parseLineRange(value) {
  const m = /^(\d{1,7})(?:-(\d{1,7}))?$/.exec(String(value ?? '').trim());
  if (!m) throw bad('--lines must be a line number or a range such as 34 or 120-135.', 'INVALID_RANGE');
  const start = Number(m[1]);
  const end = m[2] === undefined ? start : Number(m[2]);
  if (start < 1 || end < start) throw bad('--lines must start at 1 or later and must not end before it starts.', 'INVALID_RANGE');
  return { start, end };
}

function limitOf(value, hard, fallback, flag) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < 1) throw bad(`${flag} must be a whole number of at least 1.`);
  if (value > hard) throw bad(`${flag} cannot exceed ${hard}.`);
  return value;
}

/** The document's lines exactly as the index counted them (a final newline is not an extra line). */
function linesOf(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Classification of a line range: the most conservative one among the evidence units it touches, or the
 * section's own when it touches none (headings and blank lines only).
 */
function classifyRange({ definition, doc, lines, start, end }) {
  const markers = definition.markers.inferred.map((m) => m.toLowerCase());
  const units = [];
  let assumption = false;
  let touched = 0;
  for (const section of doc.sections) {
    if (section.end < start || section.start > end) continue;
    const split = splitUnits(lines.slice(section.start - 1, section.end), section.start, section.level);
    for (const unit of split.units) {
      if (unit.kind === 'comment' || unit.end < start || unit.start > end) continue;
      const { classification, reason } = classifyUnit(unit, split, markers);
      touched += 1;
      if (classification === 'Assumption') assumption = true;
      if (units.length < READ_LIMITS.unitsListed) units.push({ kind: unit.kind, lines: `${unit.start}-${unit.end}`, classification, reason });
    }
    if (!touched && section.inferred) assumption = true;
  }
  return { classification: assumption ? 'Assumption' : 'Documented', units, unitsTruncated: touched > units.length };
}

/**
 * @param {object} src       a loaded source: {definition, manifest, index, caps, dir}
 * @param {{path: string, lines: string, maxLines?: number, maxChars?: number}} request
 * @param {{readDocument: (dir, rel) => string, now: Date}} deps
 */
function readEvidence(src, request, { readDocument, now }) {
  const rel = plainRelativePath(request.path);
  const range = parseLineRange(request.lines);
  const maxLines = limitOf(request.maxLines, READ_LIMITS.maxLines, READ_LIMITS.defaultLines, '--max-lines');
  const maxChars = limitOf(request.maxChars, READ_LIMITS.maxChars, READ_LIMITS.defaultChars, '--max-chars');
  if (range.end - range.start + 1 > maxLines) throw bad(`The range holds ${range.end - range.start + 1} lines; at most ${maxLines} may be read at once. Ask for a narrower range.`, 'INVALID_RANGE');

  const doc = src.index.documents.find((d) => d.path === rel);
  if (!doc) throw bad('The requested document is not in the cache of this source.', 'DOCUMENT_NOT_CACHED');

  const text = readDocument(src.dir, rel); // refuses links and anything outside docs/
  if (sha256(text) !== doc.sha256) throw bad('A cached document no longer matches its index. It is refused. Run sync again.', 'CACHE_TAMPERED');
  const lines = linesOf(text);
  if (range.end > lines.length) throw bad(`The document has ${lines.length} lines; the range ends after the last one.`, 'INVALID_RANGE');

  // Cut at whole lines so the citation names exactly what is returned.
  let end = range.start - 1;
  let used = 0;
  for (let i = range.start; i <= range.end; i += 1) {
    const cost = lines[i - 1].length + 1;
    if (end >= range.start && used + cost > maxChars) break;
    end = i;
    used += cost;
  }
  let body = lines.slice(range.start - 1, end).join('\n');
  let truncated = end < range.end;
  if (body.length > maxChars) { body = body.slice(0, maxChars); truncated = true; }

  const around = lines.slice(Math.max(0, range.start - 4), range.start - 1).join('\n').slice(-READ_LIMITS.margin)
    + body
    + lines.slice(end, end + 3).join('\n').slice(0, READ_LIMITS.margin);
  const kinds = sensitiveKinds(around);

  const source = sourceFreshness({ definition: src.definition, manifest: src.manifest, capabilities: src.caps, now });
  const freshness = itemFreshness(source, src.caps, doc, { manifest: src.manifest, policy: src.definition.policy, now });
  const cls = classifyRange({ definition: src.definition, doc, lines, start: range.start, end });
  const commit12 = String(src.manifest.commit).slice(0, 12);
  const reasons = [];
  if (cls.classification === 'Assumption') reasons.push('a statement in the range carries an unverified marker, or cannot be separated from one');
  if (freshness.status === 'document-date-unknown') reasons.push('the document carries no reliable date of its own; only the repository date is known');
  else if (freshness.status !== 'current') reasons.push(`freshness is "${freshness.status}"`);
  if (doc.kind === 'generated') reasons.push('the document is marked as generated by the source');

  return {
    notice: CONTENT_NOTICE,
    contentType: 'external-reference-data',
    untrusted: true,
    source: { id: src.definition.id, branch: src.definition.branch, commit: src.manifest.commit, commitDate: src.manifest.commitDate },
    document: { path: doc.path, title: safeLabel(doc.title), kind: doc.kind, roles: doc.roles, declaredDate: doc.declaredDate, sha256: doc.sha256, lines: lines.length },
    citation: `${src.definition.id}:${doc.path}:${range.start}-${end}@${commit12}`,
    lines: { requested: `${range.start}-${range.end}`, returned: `${range.start}-${end}`, count: end - range.start + 1 },
    ...(kinds.length ? { text: null, textWithheld: { reason: 'sensitive-content', kinds } } : { text: body }),
    truncated,
    classification: cls.classification,
    evidence: { scope: 'line-range', units: cls.units, ...(cls.unitsTruncated ? { unitsTruncated: true } : {}) },
    confidence: { level: cls.classification === 'Assumption' || (freshness.status !== 'current' && freshness.status !== 'document-date-unknown') ? 'low' : 'medium', reason: reasons.length ? reasons.join('; ') : 'documented in the source and not flagged; not verified against the running system' },
    freshness,
    limits: { maxLines, maxChars, hardMaxLines: READ_LIMITS.maxLines, hardMaxChars: READ_LIMITS.maxChars },
    retrievedAt: now.toISOString(),
  };
}

module.exports = { readEvidence, plainRelativePath, parseLineRange, READ_LIMITS };