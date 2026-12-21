'use strict';

// Freshness: how old is the knowledge, and has the source itself flagged any of it?
//
// Two different things are kept apart:
//
//   repository freshness   the date of the knowledge repository's own last commit
//   document freshness     the date a document states about itself, when one can be read reliably
//
// A recent repository commit does not make every document current, so an item is "current" only when its
// own document says so. A document with no reliable date is reported as "document-date-unknown" — never
// guessed. And nothing here is ever "verified": freshness says how old documentation is, not whether it
// matches the source code or a deployed system.
//
// Two optional capabilities read a metadata file the definition names. Both are declarative, both are
// reported as unsupported, missing or invalid when they cannot be used, and neither is ever guessed.

const fs = require('fs');
const path = require('path');
const cache = require('./cache');
const { isAllowedDocument } = require('./glob');

const DAY = 24 * 60 * 60 * 1000;
const STATUS_ORDER = Object.freeze(['current', 'aging', 'document-date-unknown', 'flagged-for-recheck', 'stale', 'unknown']);
const worst = (a, b) => (STATUS_ORDER.indexOf(a) >= STATUS_ORDER.indexOf(b) ? a : b);

function readMeta(dir, rel) {
  const root = cache.metaDir(dir);
  const abs = path.resolve(root, rel);
  if (!cache.within(root, abs)) return null;
  try { const st = fs.lstatSync(abs); return st.isFile() ? fs.readFileSync(abs, 'utf8').replace(/^﻿/, '') : null; } catch { return null; }
}

/** `json-map`: a flat JSON object of name -> short text (for example component -> commit reference). */
function parseJsonMap(text) {
  const obj = JSON.parse(text);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('not an object');
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v !== 'string' || !/^[\w .:/@+-]{1,120}$/.test(k) || !/^[\w.:/@+-]{1,120}$/.test(v)) throw new Error('unexpected entry');
    out[k] = v;
  }
  return out;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** `markdown-table`: every table in the file that has the key column; returns that column's values. */
function parseTableKeys(text, keyColumn) {
  const lines = text.split(/\r?\n/);
  const keys = [];
  let found = false;
  for (let i = 0; i + 1 < lines.length; i += 1) {
    if (!/^\s*\|/.test(lines[i]) || !/^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) continue;
    const col = cells(lines[i]).findIndex((c) => c.toLowerCase() === keyColumn.toLowerCase());
    if (col < 0) continue;
    found = true;
    for (let r = i + 2; r < lines.length && /^\s*\|/.test(lines[r]); r += 1) { const c = cells(lines[r])[col]; if (c) keys.push(c); }
  }
  if (!found) throw new Error('key column not found');
  return keys;
}

/** Resolves a table cell (a Markdown link or a plain path) to a source-relative document path. */
function cellToPath(cell, metaRel) {
  const link = /\]\(([^)#\s]+)(?:#[^)]*)?\)/.exec(cell);
  const raw = (link ? link[1] : cell.replace(/[`*]/g, '')).trim();
  if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  const joined = link ? path.posix.normalize(path.posix.join(path.posix.dirname(metaRel), raw)) : path.posix.normalize(raw);
  return joined.startsWith('..') || path.posix.isAbsolute(joined) ? null : joined;
}

/**
 * Reads the optional capabilities of a source from its cached metadata files.
 * A flagged path is kept only if the approved definition allows that document: the name of an excluded
 * file must not leave the tool, even as metadata. The number left out is reported, never the names.
 */
function readCapabilities(dir, definition) {
  const out = { 'source-commits': { status: 'unsupported' }, 'drift-list': { status: 'unsupported' } };
  for (const m of definition.metadataFiles) {
    const text = readMeta(dir, m.path);
    if (text === null) { out[m.capability] = { status: 'missing' }; continue; }
    try {
      if (m.capability === 'source-commits') out[m.capability] = { status: 'supported', commits: parseJsonMap(text) };
      else {
        const all = [...new Set(parseTableKeys(text, m.keyColumn).map((c) => cellToPath(c, m.path)).filter(Boolean))];
        const flagged = all.filter((p) => isAllowedDocument(definition, p)).sort();
        out[m.capability] = { status: 'supported', flagged, outsideApprovedScope: all.length - flagged.length };
      }
    } catch { out[m.capability] = { status: 'invalid' }; }
  }
  return out;
}

const ageDays = (iso, now) => { const t = Date.parse(iso); return Number.isNaN(t) ? null : Math.max(0, Math.floor((now.getTime() - t) / DAY)); };
const byPolicy = (age, policy) => (age === null ? 'unknown' : age > policy.staleAfterDays ? 'stale' : age > policy.warnAfterDays ? 'aging' : 'current');

/**
 * Document-level freshness from the date a document states in its first lines.
 * The date is used only when it is reliable: a real calendar date that is not later than the knowledge
 * repository's own commit (a later date is a plan or a typo, not a statement about this version).
 */
function documentFreshness(doc, manifest, policy, now) {
  const declared = doc.declaredDate;
  if (!declared) return { status: 'unknown', declaredDate: null, ageDays: null, basis: 'the document states no date in its first lines' };
  const t = Date.parse(`${declared}T00:00:00Z`);
  const valid = !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === declared;
  const commit = Date.parse(manifest.commitDate);
  if (!valid || Number.isNaN(commit) || t > commit + DAY) return { status: 'unknown', declaredDate: declared, ageDays: null, basis: 'the stated date is not usable: it is not a real date, or it is later than the repository commit' };
  const age = ageDays(new Date(t).toISOString(), now);
  return { status: byPolicy(age, policy), declaredDate: declared, ageDays: age, basis: 'the latest date stated in the document\'s first lines' };
}

/** Source-level freshness: the repository, plus a count of documents by their own freshness. */
function sourceFreshness({ definition, manifest, capabilities, index, now = new Date(), remoteCommit }) {
  const age = ageDays(manifest.commitDate, now);
  const { warnAfterDays, staleAfterDays } = definition.policy;
  const out = {
    status: byPolicy(age, definition.policy),
    scope: 'repository',
    knowledgeCommit: manifest.commit,
    knowledgeCommitDate: manifest.commitDate,
    knowledgeAgeDays: age,
    syncedAt: manifest.syncedAt,
    syncAgeDays: ageDays(manifest.syncedAt, now),
    policy: { warnAfterDays, staleAfterDays },
    remote: remoteCommit === undefined ? { checked: false } : remoteCommit === null ? { checked: true, reachable: false } : { checked: true, reachable: true, commit: remoteCommit, cacheIsBehind: remoteCommit !== manifest.commit },
    sourceCodeVersions: capabilities['source-commits'].status === 'supported' ? capabilities['source-commits'].commits : null,
    flaggedDocuments: capabilities['drift-list'].status === 'supported' ? capabilities['drift-list'].flagged.length : null,
    flaggedOutsideApprovedScope: capabilities['drift-list'].status === 'supported' ? capabilities['drift-list'].outsideApprovedScope : null,
    note: 'This is the freshness of the knowledge repository. Each document has its own freshness, and neither is evidence that a document matches the current source code or any deployed environment.',
  };
  if (index) {
    const documents = { current: 0, aging: 0, stale: 0, unknown: 0 };
    for (const d of index.documents) documents[documentFreshness(d, manifest, definition.policy, now).status] += 1;
    out.documents = documents;
  }
  if (out.remote.checked && out.remote.reachable && out.remote.cacheIsBehind) out.status = worst(out.status, 'aging');
  return out;
}

/**
 * Item-level freshness. The overall status is the worse of the repository and the document; a document
 * with no reliable date is "document-date-unknown" (unless something worse applies), never "current".
 */
function itemFreshness(source, capabilities, doc, { manifest, policy, now = new Date() }) {
  const flagged = capabilities['drift-list'].status === 'supported' && capabilities['drift-list'].flagged.includes(doc.path);
  const document = documentFreshness(doc, manifest, policy, now);
  let status = worst(source.status, document.status === 'unknown' ? 'document-date-unknown' : document.status);
  if (flagged) status = worst(status, 'flagged-for-recheck');
  return {
    status,
    repository: { status: source.status, commitDate: source.knowledgeCommitDate, ageDays: source.knowledgeAgeDays },
    document,
    flaggedBySource: capabilities['drift-list'].status === 'supported' ? flagged : 'unsupported',
  };
}

module.exports = { readCapabilities, sourceFreshness, itemFreshness, documentFreshness, parseJsonMap, parseTableKeys, cellToPath, STATUS_ORDER };
