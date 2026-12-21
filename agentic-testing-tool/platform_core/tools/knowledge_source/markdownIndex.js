'use strict';

// The generic Markdown index: Source -> Document -> Section, with Identifiers and Entities.
//
// It needs nothing from the source except Markdown files. Everything else — identifier patterns, entity
// aliases, document roles, "inferred" and "generated" markers — comes from the approved definition.
// The index stores headings, line ranges and hashes. It never stores document text.

const crypto = require('crypto');
const { matchesAny } = require('./glob');

const INDEX_SCHEMA = 'knowledge-index/1';
const HEAD_LINES = 12;          // where a document's own date / reference stamps are looked for
const MAX_IDS_PER_SECTION = 60;
const MAX_LINE_FOR_REGEX = 2000; // longer lines are skipped by configured patterns (keeps matching bounded)

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cleanHeading = (s) => s.replace(/\s+#+\s*$/, '').replace(/[`*_]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();

/** Splits a document into sections by ATX heading, ignoring headings inside fenced code blocks. */
function splitSections(lines) {
  const heads = [];
  let fence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; continue; }
    if (fence) continue;
    const h = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/.exec(lines[i]);
    if (h) heads.push({ level: h[1].length, heading: cleanHeading(h[2]), start: i + 1 });
  }
  const sections = [];
  if (!heads.length || heads[0].start > 1) {
    const end = heads.length ? heads[0].start - 1 : lines.length;
    if (lines.slice(0, end).some((l) => l.trim())) sections.push({ level: 0, heading: '', start: 1, end });
  }
  heads.forEach((h, i) => sections.push({ ...h, end: i + 1 < heads.length ? heads[i + 1].start - 1 : lines.length }));
  return sections;
}

/** Compiles the definition's patterns and aliases once per indexing run. */
function compile(definition) {
  return {
    patterns: definition.identifierPatterns.map((p) => ({ kind: p.kind, confidence: p.confidence, re: new RegExp(p.regex, 'g') })),
    aliases: definition.aliases.map((a) => ({ entity: a.entity, re: new RegExp(`(?<![A-Za-z0-9])(?:${a.terms.map(escapeRe).join('|')})(?![A-Za-z0-9])`, 'i') })),
    inferred: definition.markers.inferred.map((m) => m.toLowerCase()),
    generated: definition.markers.generated.map((m) => m.toLowerCase()),
  };
}

function identifiersOf(text, compiled) {
  const found = new Map();
  for (const line of text.split('\n')) {
    if (line.length > MAX_LINE_FOR_REGEX) continue;
    for (const p of compiled.patterns) {
      p.re.lastIndex = 0;
      let m;
      let guard = 0;
      while ((m = p.re.exec(line)) && guard < 200) {
        guard += 1;
        if (m[0] === '') { p.re.lastIndex += 1; continue; }
        const value = m[0].trim();
        if (value && value.length <= 200) found.set(`${p.kind}\u0000${value}`, { kind: p.kind, value, confidence: p.confidence });
        if (found.size >= MAX_IDS_PER_SECTION) return [...found.values()];
      }
    }
  }
  return [...found.values()].sort((a, b) => (a.kind + a.value < b.kind + b.value ? -1 : 1));
}

/**
 * Indexes one document. `rel` is its source-relative path.
 * @returns {{path, title, lines, sha256, kind, roles, declaredDate, declaredRefs, sections}}
 */
function indexDocument(rel, text, definition, compiled = compile(definition)) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop(); // a final newline is not an extra line
  const head = lines.slice(0, HEAD_LINES).join('\n');
  const headLower = head.toLowerCase();
  const dates = head.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
  const sections = splitSections(lines).map((s) => {
    const body = lines.slice(s.start - 1, s.end).join('\n');
    const lower = body.toLowerCase();
    const out = { heading: s.heading, level: s.level, start: s.start, end: s.end, sha256: sha256(body) };
    const identifiers = identifiersOf(body, compiled);
    if (identifiers.length) out.identifiers = identifiers;
    const entities = compiled.aliases.filter((a) => a.re.test(body)).map((a) => a.entity).sort();
    if (entities.length) out.entities = entities;
    if (compiled.inferred.some((m) => lower.includes(m))) out.inferred = true;
    return out;
  });
  const firstHeading = sections.find((s) => s.level === 1) || sections.find((s) => s.level > 0);
  return {
    path: rel,
    title: firstHeading ? firstHeading.heading : rel.split('/').pop().replace(/\.[^.]+$/, ''),
    lines: lines.length,
    sha256: sha256(text),
    kind: compiled.generated.some((m) => headLower.includes(m)) ? 'generated' : 'authored',
    roles: definition.documentRoles.filter((r) => matchesAny(rel, r.paths)).map((r) => r.role).sort(),
    declaredDate: dates.length ? dates.slice().sort().pop() : null,
    declaredRefs: [...new Set((head.match(/`[0-9a-f]{7,40}`/g) || []).map((x) => x.slice(1, -1)))].slice(0, 10),
    sections,
  };
}

/** Builds the whole index. Deterministic: the same commit and definition always give the same bytes. */
function buildIndex({ definition, fingerprint, commit, documents, readText }) {
  const compiled = compile(definition);
  const docs = documents.slice().sort().map((rel) => indexDocument(rel, readText(rel), definition, compiled));
  return {
    schema: INDEX_SCHEMA,
    sourceId: definition.id,
    definitionSha256: fingerprint,
    commit,
    counts: { documents: docs.length, sections: docs.reduce((n, d) => n + d.sections.length, 0) },
    documents: docs,
  };
}

module.exports = { INDEX_SCHEMA, splitSections, indexDocument, buildIndex, compile, sha256 };
