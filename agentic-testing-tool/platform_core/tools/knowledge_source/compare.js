'use strict';

// Compares two text-free snapshots of the same source, taken under the same approved definition.
//
// Sections are matched by document path + heading path (+ occurrence of that heading path). A section is
//   unchanged   same content hash (its lines may have shifted)
//   modified    different hash — its evidence units are compared by hash, kind and order
//   added / removed   present on one side only
//   moved       removed in one place and added in another with the identical hash
// Nothing is guessed: a renamed heading is a removal plus an addition, never "the same section".
//
// What a change is about is judged from the CHANGED text only: identifier-based categories use the identifiers of the
// changed evidence units (plus identifiers added to or removed from the section), and `entities` are the entities those
// units name — on the old side for deleted text, the new side for added text, both for modified text. Unchanged text
// elsewhere in the section is context (`sectionEntities`), never evidence. A section that is added or removed as a
// whole is changed text throughout, its heading included; a section moved unchanged names no changed entity.
//
// `documentKind` is "generated" or "authored" only as the approved definition's generated markers decide it; with no
// generated marker configured, nothing can be told apart and it is "unknown".
//
// A change says what the documentation now says differently. It never says the application changed or that
// anything was deployed.

const crypto = require('crypto');
const { matchesAny } = require('./glob');
const { KnowledgeSourceError } = require('./errors');

const DEPLOYMENT_NOTE = 'unknown — documentation change only; not evidence that the application changed or that anything was deployed';
const idKey = (i) => `${i.kind}\u0000${i.value}`;

function sectionMap(snapshot) {
  const m = new Map();
  for (const d of snapshot.documents) for (const s of d.sections) m.set(`${d.path}\u0001${s.headingPath}\u0001${s.occurrence}`, { doc: d, s });
  return m;
}

/** Units that differ between two versions of a section: removed (old) and added (new), paired by kind in order. */
function unitDiff(oldS, newS) {
  const count = (units) => { const c = new Map(); for (const u of units) c.set(u.sha, (c.get(u.sha) || 0) + 1); return c; };
  const left = count(newS.units); const right = count(oldS.units);
  const removed = oldS.units.filter((u) => { const n = left.get(u.sha) || 0; if (n > 0) { left.set(u.sha, n - 1); return false; } return true; });
  const added = newS.units.filter((u) => { const n = right.get(u.sha) || 0; if (n > 0) { right.set(u.sha, n - 1); return false; } return true; });
  const out = [];
  const pool = [...added];
  for (const r of removed) {
    const i = pool.findIndex((a) => a.kind === r.kind);
    if (i >= 0) { const a = pool.splice(i, 1)[0]; out.push({ type: 'modified', kind: a.kind, fromLines: `${r.start}-${r.end}`, toLines: `${a.start}-${a.end}`, from: r, to: a }); } else out.push({ type: 'removed', kind: r.kind, fromLines: `${r.start}-${r.end}`, from: r });
  }
  for (const a of pool) out.push({ type: 'added', kind: a.kind, toLines: `${a.start}-${a.end}`, to: a });
  return out;
}

function identifierDelta(oldS, newS) {
  const o = new Map((oldS ? oldS.identifiers : []).map((i) => [idKey(i), i]));
  const n = new Map((newS ? newS.identifiers : []).map((i) => [idKey(i), i]));
  return { added: [...n].filter(([k]) => !o.has(k)).map(([, v]) => v), removed: [...o].filter(([k]) => !n.has(k)).map(([, v]) => v) };
}

const inferredUnits = (s) => (s ? s.units.filter((u) => u.inferred).length + (s.headingInferred ? 1 : 0) : 0);

/** "generated" / "authored" as the approved markers decide; "unknown" when no generated marker is configured. */
function documentKindOf(doc, definition) {
  if (!doc) return 'unknown';
  if (doc.kind === 'generated') return 'generated';
  if (doc.kind === 'authored' && definition.markers && definition.markers.generated.length) return 'authored';
  return 'unknown';
}

const uniq = (xs) => [...new Set(xs)].sort();

/** Entities of the changed text: changed units on each side; a whole added/removed section includes its heading. */
function changedEntities(type, oldS, newS, units) {
  if (type === 'moved') return [];
  if (type === 'added' || type === 'removed') { const s = newS || oldS; return uniq([...(s.headingEntities || []), ...s.units.flatMap((u) => u.entities || [])]); }
  return uniq(units.flatMap((u) => [...((u.from && u.from.entities) || []), ...((u.to && u.to.entities) || [])]));
}

/** Categories from the approved definition only, plus the two the engine decides itself. Identifier kinds: changed text only. */
function categorize(definition, doc, oldS, newS, ids, units, unitIds) {
  const categories = []; const basis = [];
  const roles = doc.roles || [];
  const kinds = new Set([...ids.added, ...ids.removed, ...unitIds].map((i) => i.kind));
  for (const c of definition.impactCategories || []) {
    const why = [];
    const role = c.when.roles.find((r) => roles.includes(r)); if (role) why.push(`role ${role}`);
    const kind = c.when.identifierKinds.find((k) => kinds.has(k)); if (kind) why.push(`identifier kind ${kind}`);
    if (c.when.paths.length && matchesAny(doc.path, c.when.paths)) why.push('configured path');
    if (why.length && !categories.includes(c.category)) { categories.push(c.category); basis.push(`${c.category}: ${why.join(', ').replace(/identifier kind (S+)/, 'identifier kind $1 in the changed text')}`); }
  }
  const before = inferredUnits(oldS); const after = inferredUnits(newS);
  const markerChanged = before !== after || units.some((u) => (u.from && u.from.inferred) !== (u.to && u.to.inferred) && u.type === 'modified') || units.some((u) => (u.from || u.to).inferred);
  if (markerChanged) { categories.push('assumption'); basis.push(`assumption: unverified markers ${before} → ${after}`); }
  if (!categories.length) { categories.push('documentation-only'); basis.push('documentation-only: no configured role, identifier kind or path, and no marker change'); }
  return { categories, basis, markers: { before, after } };
}

const citation = (source, docPath, s, commit) => (s ? `${source}:${docPath}:${s.start}-${s.end}@${String(commit).slice(0, 12)}` : null);

/**
 * @param {object} definition  the currently approved definition (for categories)
 * @param {object} from, to     loaded snapshots
 * @returns {object}            the ChangeSet
 */
function compareSnapshots(definition, from, to) {
  if (from.sourceId !== to.sourceId || from.projectKey !== to.projectKey) throw new KnowledgeSourceError('The two snapshots belong to different sources or projects and are never compared.', 'SNAPSHOT_FOREIGN');
  if (from.definitionSha256 !== to.definitionSha256) {
    throw new KnowledgeSourceError(`The snapshots were taken under different approved definitions (${from.definitionSha256.slice(0, 12)} and ${to.definitionSha256.slice(0, 12)}). Comparing them could report a change of configuration as a change of documentation, so they are not compared.`, 'SNAPSHOT_FINGERPRINT_MISMATCH');
  }
  const a = sectionMap(from); const b = sectionMap(to);
  const raw = [];
  for (const [k, { doc, s }] of b) {
    const old = a.get(k);
    if (!old) raw.push({ type: 'added', doc, newS: s });
    else if (old.s.sha !== s.sha) raw.push({ type: 'modified', doc, oldDoc: old.doc, oldS: old.s, newS: s });
  }
  for (const [k, { doc, s }] of a) if (!b.has(k)) raw.push({ type: 'removed', doc, oldS: s });
  // Moved: an identical section removed in one place and added in another.
  for (const r of raw.filter((x) => x.type === 'removed')) {
    const m = raw.find((x) => x.type === 'added' && !x.movedFrom && x.newS.sha === r.oldS.sha);
    if (m) { m.type = 'moved'; m.movedFrom = r; m.oldS = r.oldS; m.oldDoc = r.doc; r.drop = true; }
  }
  const changes = raw.filter((x) => !x.drop).map((x) => {
    const units = x.type === 'modified' ? unitDiff(x.oldS, x.newS) : x.type === 'added' ? x.newS.units.map((u) => ({ type: 'added', kind: u.kind, toLines: `${u.start}-${u.end}`, to: u })) : x.type === 'removed' ? x.oldS.units.map((u) => ({ type: 'removed', kind: u.kind, fromLines: `${u.start}-${u.end}`, from: u })) : [];
    const ids = x.type === 'moved' ? { added: [], removed: [] } : identifierDelta(x.oldS, x.newS);
    const unitIds = units.flatMap((u) => [...((u.from && u.from.identifiers) || []), ...((u.to && u.to.identifiers) || [])]);
    const cat = x.type === 'moved' ? { categories: ['documentation-only'], basis: ['documentation-only: the section moved unchanged'], markers: { before: inferredUnits(x.oldS), after: inferredUnits(x.newS) } } : categorize(definition, x.doc, x.oldS, x.newS, ids, units, unitIds);
    const kind = documentKindOf(x.doc, definition); const kindBefore = x.oldDoc ? documentKindOf(x.oldDoc, definition) : kind;
    const key = `${to.sourceId}|${from.commit}|${to.commit}|${x.type}|${(x.oldDoc || x.doc).path}|${(x.oldS || x.newS).headingPath}|${x.doc.path}|${(x.newS || x.oldS).headingPath}`;
    return {
      changeId: `KC-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 12)}`,
      type: x.type,
      document: x.doc.path,
      documentKind: kind,
      ...(kindBefore !== kind ? { documentKindBefore: kindBefore } : {}),
      ...(x.type === 'moved' ? { movedFrom: x.oldDoc.path } : {}),
      section: { headingPath: (x.newS || x.oldS).headingPath, fromLines: x.oldS ? `${x.oldS.start}-${x.oldS.end}` : null, toLines: x.newS ? `${x.newS.start}-${x.newS.end}` : null },
      citationFrom: citation(from.sourceId, (x.oldDoc || x.doc).path, x.oldS, from.commit),
      citationTo: citation(to.sourceId, x.doc.path, x.newS, to.commit),
      units: units.map((u) => ({ type: u.type, kind: u.kind, fromLines: u.fromLines || null, toLines: u.toLines || null, identifiers: [...new Map([...((u.from && u.from.identifiers) || []), ...((u.to && u.to.identifiers) || [])].map((i) => [idKey(i), i])).values()] })),
      identifiers: { added: ids.added, removed: ids.removed, inChangedUnits: [...new Map(unitIds.map((i) => [idKey(i), i])).values()] },
      entities: changedEntities(x.type, x.oldS, x.newS, units),
      sectionEntities: uniq([...((x.oldS && x.oldS.entities) || []), ...((x.newS && x.newS.entities) || [])]),
      roles: x.doc.roles || [],
      markers: cat.markers,
      categories: cat.categories,
      basis: cat.basis,
      deployment: DEPLOYMENT_NOTE,
    };
  }).sort((p, q) => (p.document < q.document ? -1 : p.document > q.document ? 1 : 0) || String(p.section.toLines || p.section.fromLines).localeCompare(String(q.section.toLines || q.section.fromLines), undefined, { numeric: true }));
  const counts = changes.reduce((m, c) => { m[c.type] = (m[c.type] || 0) + 1; return m; }, { added: 0, modified: 0, removed: 0, moved: 0 });
  counts.byDocumentKind = changes.reduce((m, c) => { m[c.documentKind] = (m[c.documentKind] || 0) + 1; return m; }, { authored: 0, generated: 0, unknown: 0 });
  return {
    sourceId: to.sourceId, definitionSha256: to.definitionSha256,
    from: { commit: from.commit, commitDate: from.commitDate, takenAt: from.takenAt },
    to: { commit: to.commit, commitDate: to.commitDate, takenAt: to.takenAt },
    unchanged: changes.length === 0, counts, deployment: DEPLOYMENT_NOTE, changes,
  };
}

module.exports = { compareSnapshots, documentKindOf, DEPLOYMENT_NOTE };
