'use strict';

// Knowledge snapshots: a text-free record of one synchronized version of a source, kept so two versions can be
// compared later.
//
//   <cache>/<project>/<source>/snapshots/<commit>__<fingerprint12>.json.gz
//
// A snapshot holds, per document and section: path, heading path, line range, a content hash, the unverified flag,
// identifiers and entities — and per evidence unit: kind, line range, hash, unverified flag, identifiers and entities
// (schema 2: unit entities let a comparison say which entities the CHANGED text names, including text that was
// deleted, without keeping that text). A section's heading is not a unit; its entities are kept as headingEntities.
// It never holds document text. It is taken from the approved cache, under the definition approved at that time,
// and that definition's fingerprint is part of its identity: snapshots taken under different fingerprints are never
// compared with each other.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const cache = require('./cache');
const { splitUnits, hasMarker } = require('./evidenceUnits');
const { compile } = require('./markdownIndex');
const { KnowledgeSourceError } = require('./errors');

const SNAPSHOT_SCHEMA = 'knowledge-snapshot/2';
const OUTDATED_SCHEMAS = ['knowledge-snapshot/1'];
const RETAIN_DEFAULT = 10;
const hash16 = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const snapshotsDir = (dir) => path.join(dir, 'snapshots');
const fileNameOf = (commit, fingerprint) => `${commit}__${fingerprint.slice(0, 12)}.json.gz`;

/** Identifiers in one piece of text, using the definition's configured patterns (no text is kept). */
function unitIdentifiers(text, compiled) {
  const out = new Set();
  for (const line of text.split('\n')) {
    if (line.length > 2000) continue;
    for (const p of compiled.patterns) {
      p.re.lastIndex = 0;
      let m; let guard = 0;
      while ((m = p.re.exec(line)) && guard < 200) { guard += 1; if (m[0] === '') { p.re.lastIndex += 1; continue; } const v = m[0].trim(); if (v && v.length <= 200) out.add(`${p.kind}\u0000${v}`); }
    }
  }
  return [...out].sort().map((x) => { const [kind, value] = x.split('\u0000'); return { kind, value }; });
}

/** Entities (approved alias names) one piece of text mentions — the same matching the index uses for sections. */
const unitEntities = (text, compiled) => compiled.aliases.filter((a) => a.re.test(text)).map((a) => a.entity).sort();

/** Builds the text-free snapshot of the cache as it is now. */
function buildSnapshot({ definition, fingerprint, manifest, index, readText, now = new Date() }) {
  const compiled = compile(definition);
  const markers = definition.markers.inferred.map((m) => m.toLowerCase());
  const documents = index.documents.map((d) => {
    const lines = readText(d.path).replace(/\r\n?/g, '\n').split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    const stack = [];
    const seen = new Map();
    const sections = d.sections.map((s) => {
      while (stack.length && stack[stack.length - 1].level >= s.level && s.level > 0) stack.pop();
      if (s.level > 0) stack.push({ level: s.level, heading: s.heading });
      const headingPath = s.level > 0 ? stack.map((x) => x.heading).join(' > ') : '';
      const occurrence = (seen.get(headingPath) || 0) + 1;
      seen.set(headingPath, occurrence);
      const split = splitUnits(lines.slice(s.start - 1, s.end), s.start, s.level);
      return {
        headingPath, occurrence, level: s.level, start: s.start, end: s.end, sha: s.sha256.slice(0, 16),
        inferred: Boolean(s.inferred), identifiers: s.identifiers || [], entities: s.entities || [],
        headingInferred: Boolean(split.heading && hasMarker(split.heading.text, markers)),
        headingEntities: split.heading ? unitEntities(split.heading.text, compiled) : [],
        units: split.units.map((u) => {
          const ids = unitIdentifiers(u.text, compiled);
          const ents = unitEntities(u.text, compiled);
          return { kind: u.kind, start: u.start, end: u.end, sha: hash16(u.text), inferred: hasMarker(u.text, markers), ...(ids.length ? { identifiers: ids } : {}), ...(ents.length ? { entities: ents } : {}) };
        }),
      };
    });
    return { path: d.path, sha: d.sha256.slice(0, 16), kind: d.kind, roles: d.roles, sections };
  });
  return {
    schema: SNAPSHOT_SCHEMA, sourceId: definition.id, projectKey: manifest.projectKey, definitionSha256: fingerprint,
    commit: manifest.commit, commitDate: manifest.commitDate, takenAt: now.toISOString(), documents,
  };
}

function readSnapshotFile(file) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
}

/** Every snapshot held for a source, newest first (by when it was taken). Unreadable files are reported, never used. */
function listSnapshots(dir) {
  let names = [];
  try { names = fs.readdirSync(snapshotsDir(dir)).filter((n) => n.endsWith('.json.gz')); } catch { return []; }
  const out = [];
  for (const n of names) {
    const file = path.join(snapshotsDir(dir), n);
    try {
      const s = readSnapshotFile(file);
      if (s.schema !== SNAPSHOT_SCHEMA) { out.push({ file, unreadable: true, reason: OUTDATED_SCHEMAS.includes(s.schema) ? 'outdated-schema' : 'unknown-schema', schema: s.schema || null, commit: s.commit || null, definitionSha256: s.definitionSha256 || null }); continue; }
      out.push({ file, commit: s.commit, commitDate: s.commitDate, takenAt: s.takenAt, definitionSha256: s.definitionSha256, sourceId: s.sourceId, projectKey: s.projectKey, bytes: fs.statSync(file).size });
    } catch { out.push({ file, unreadable: true, reason: 'unreadable' }); }
  }
  return out.filter((x) => !x.unreadable).sort((a, b) => (a.takenAt < b.takenAt ? 1 : a.takenAt > b.takenAt ? -1 : 0)).concat(out.filter((x) => x.unreadable));
}

/**
 * Stores the snapshot of the current cache, then trims the store to `retain` snapshots and the cache size limit.
 * Never deletes the current snapshot or the newest earlier snapshot taken under the current fingerprint — the only
 * usable comparison baseline. When the limit still cannot be met, the new snapshot is not kept and the reason is
 * reported; nothing already stored is corrupted.
 * @returns {{stored: boolean, file?: string, existing?: boolean, removed: string[], reason?: string, retained: number}}
 */
function storeSnapshot({ base, dir, snapshot, limitBytes, retain = RETAIN_DEFAULT, contentBytes }) {
  const sd = snapshotsDir(dir);
  if (!cache.within(dir, sd)) throw new KnowledgeSourceError('The snapshot folder left the cache folder.', 'CACHE_PATH_NOT_ALLOWED');
  fs.mkdirSync(sd, { recursive: true });
  const name = fileNameOf(snapshot.commit, snapshot.definitionSha256);
  const target = path.join(sd, name);
  if (fs.existsSync(target)) return { stored: true, existing: true, file: target, removed: [], retained: listSnapshots(dir).length };
  const data = zlib.gzipSync(Buffer.from(JSON.stringify(snapshot)));
  // `contentBytes` (versioned cache): the one version's own content plus the snapshots — not every other version on disk.
  const others = Number.isFinite(contentBytes) ? contentBytes + cache.dirSize(sd) : cache.dirSize(dir);
  const protectedFiles = new Set([target]);
  const usable = listSnapshots(dir).filter((x) => x.definitionSha256 === snapshot.definitionSha256 && x.commit !== snapshot.commit);
  if (usable.length) protectedFiles.add(usable[0].file);
  // Oldest first, never a protected one.
  const candidates = listSnapshots(dir).filter((x) => !protectedFiles.has(x.file)).reverse();
  const removed = [];
  let count = listSnapshots(dir).length + 1;
  let size = others + data.length;
  const plan = [];
  for (const c of candidates) {
    if (count <= retain && size <= limitBytes) break;
    plan.push(c); count -= 1; size -= c.bytes || 0;
  }
  if (size > limitBytes) return { stored: false, removed: [], retained: listSnapshots(dir).length, reason: `Keeping this snapshot would exceed the cache limit (${Math.round(limitBytes / 1048576)} MB) even after removing every snapshot that may be removed. Nothing was changed.` };
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, target);
  for (const c of plan) { cache.removeTree(base, c.file); removed.push(path.basename(c.file)); }
  return { stored: true, file: target, removed, retained: listSnapshots(dir).length };
}

function loadSnapshot(file) {
  const s = readSnapshotFile(file);
  if (s.schema !== SNAPSHOT_SCHEMA) throw new KnowledgeSourceError(OUTDATED_SCHEMAS.includes(s.schema) ? `A snapshot was taken in an older format (${s.schema}) and is never compared; a new sync takes one in the current format.` : 'A snapshot has an unknown format and was not used.', 'SNAPSHOT_INVALID');
  return s;
}

module.exports = { SNAPSHOT_SCHEMA, OUTDATED_SCHEMAS, RETAIN_DEFAULT, buildSnapshot, storeSnapshot, listSnapshots, loadSnapshot, snapshotsDir, fileNameOf };
