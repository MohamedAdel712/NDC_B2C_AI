'use strict';

// The Knowledge Source Interface — the stable operations every caller uses.
//
//   register · approve · unregister · list        the project's registry (human-approved)
//   validateAccess · sync                         read-only Git, into an isolated cache
//   freshness · capabilities                      what the source supports and how old it is
//   search · context                              cited Knowledge Items
//   read                                          the exact lines of one cited document: bounded, from the cache only
//   compare · relationships · impactCandidates    not implemented in this version: reported, never guessed
//
// Every operation takes the project's roots, so a source is always resolved inside one project.

const fs = require('fs');
const path = require('path');
const registry = require('./registry');
const cache = require('./cache');
const gitSource = require('./gitSource');
const { buildIndex } = require('./markdownIndex');
const { searchIndex } = require('./search');
const { readCapabilities, sourceFreshness, itemFreshness } = require('./freshness');
const snapshots = require('./snapshots');
const { compareSnapshots } = require('./compare');
const { buildItem, distinctFocusLines, CONTENT_NOTICE, CLASSIFICATIONS, EVIDENCE_MODES } = require('./evidence');
const { readEvidence, plainRelativePath, parseLineRange } = require('./read');
const { KnowledgeSourceError, UNAVAILABLE_CODES, redactUrl } = require('./errors');
const { writeJsonAtomic, withFileLock } = require('../run_manager/atomicFile');
const versions = require('./versions');
const runPins = require('./runPin');
const { providerFor } = require('./providers');

// A download can take minutes; a second process waits for it instead of racing it. The holder's pid is checked as well,
// so a crashed holder never blocks anyone for the full stale age.
const SYNC_LOCK = Object.freeze({ timeoutMs: 20 * 60 * 1000, staleMs: 30 * 60 * 1000 });

// `impact-candidates` belongs to a later run_manager analysis: mapping changes onto a project's artifacts is
// pipeline knowledge, which this engine deliberately does not have.
const NOT_IMPLEMENTED = Object.freeze(['relationships', 'impact-candidates']);
const CONTEXT_WEIGHTS = Object.freeze({ title: 8, heading: 6 }); // context: what a document is about matters most
const SCENARIO_ROLE = 'scenario-catalog';

function need(roots) {
  if (!roots || typeof roots.dataRoot !== 'string' || !roots.dataRoot) throw new KnowledgeSourceError('The project data root is required.', 'INVALID_ARGUMENT');
  return roots;
}

/**
 * Resolves an approved source and the cache folder to read. Every read path goes through here.
 *   sourceDir  the source's own folder (snapshots, lock, versions)
 *   dir        the folder of the version to read: the one `run` pinned, or — with no run — the current one
 * With `run` the version is exactly the pinned one; if it cannot be had, the read fails (never a newer snapshot).
 */
function open(roots, id, { env, run } = {}) {
  need(roots);
  const approved = registry.requireApproved(roots.dataRoot, id);
  const base = cache.resolveCacheBase({ env, roots });
  const sourceDir = cache.sourceDirOf(base, roots.dataRoot, id);
  const pin = run === undefined ? null : runPins.requirePin(roots.dataRoot, run, id);
  const sel = versions.resolve(sourceDir, { pin, label: id });
  return { ...approved, base, sourceDir, dir: sel ? sel.dir : sourceDir, versionId: sel ? sel.versionId : null, pinned: Boolean(pin), run: run === undefined ? null : run };
}
const snapshotInfo = (src) => ({ pinned: src.pinned, run: src.run, versionId: src.versionId });

function register(roots, definition, opts) { return registry.registerSource(need(roots).dataRoot, definition, opts); }
function approve(roots, id, opts) { return registry.approveSource(need(roots).dataRoot, id, opts); }
function list(roots) { return registry.listSources(need(roots).dataRoot); }

/** Removes the source's cache first, then its registry entry — so no orphan knowledge is left behind. */
function unregister(roots, id, { by, reason, env } = {}) {
  need(roots);
  registry.getSource(roots.dataRoot, id);
  if (typeof by !== 'string' || !by.trim() || typeof reason !== 'string' || !reason.trim()) throw new KnowledgeSourceError('--by "<name>" and --reason "..." are required to unregister a source.', 'INVALID_ARGUMENT');
  const base = cache.resolveCacheBase({ env, roots });
  const cacheRemoved = cache.removeTree(base, cache.sourceDirOf(base, roots.dataRoot, id));
  return { ...registry.removeSource(roots.dataRoot, id, { by, reason }), cacheRemoved };
}

function validateAccess(roots, id, { env, execFileSync } = {}) {
  const { definition } = open(roots, id, { env });
  const commit = providerFor(definition.type).remoteRevision(definition, { execFileSync });
  return { id, repository: redactUrl(definition.repoUrl), branch: definition.branch, reachable: true, remoteCommit: commit };
}

/**
 * Is the cache on disk complete and built from exactly this approved definition? Checked before a download
 * is skipped, so an incomplete, foreign or outdated cache is never reused silently.
 */
function cacheIsIntact(dir, { dataRoot, sourceId, fingerprint }) {
  try {
    const { manifest, index } = cache.openCache(dir, { dataRoot, sourceId, fingerprint });
    if (index.definitionSha256 !== fingerprint || index.commit !== manifest.commit || index.documents.length !== manifest.documents) return null;
    const docs = cache.docsDir(dir);
    for (const d of index.documents) { if (!fs.lstatSync(path.join(docs, d.path)).isFile()) return null; }
    return manifest;
  } catch { return null; }
}

/** Is the source's cache (the pinned version with `run`, else the current one) intact and built from the definition approved now? Read-only. */
function cacheStatus(roots, id, { env, run } = {}) {
  const src = open(roots, id, { env, run });
  const manifest = cacheIsIntact(src.dir, { dataRoot: roots.dataRoot, sourceId: id, fingerprint: src.fingerprint });
  return { intact: Boolean(manifest), manifest, versionId: src.versionId, dir: src.dir, fingerprint: src.fingerprint };
}

/**
 * Synchronizes one approved source. When the origin's revision equals the cached one, and the cache is intact and was built
 * from the definition that is approved now, nothing is downloaded ("force" downloads anyway). A download is staged, indexed,
 * size-checked and only then promoted as a new version (versions.promote); any failure leaves the current version exactly
 * as it was. One sync of a source runs at a time; a second waits and re-checks.
 */
function sync(roots, id, opts = {}) {
  const { sourceDir } = open(roots, id, { env: opts.env });
  return withFileLock(path.join(sourceDir, '.sync.lock'), () => syncLocked(roots, id, opts), SYNC_LOCK);
}

function syncLocked(roots, id, { env, execFileSync, now = new Date(), force = false } = {}) {
  const { definition, fingerprint, base, sourceDir, dir } = open(roots, id, { env }); // re-read under the lock: another sync may just have finished
  const provider = providerFor(definition.type);
  let previous = null;
  try { previous = JSON.parse(fs.readFileSync(cache.manifestFile(dir), 'utf8')); } catch { /* first sync */ }
  if (!force) {
    const intact = cacheIsIntact(dir, { dataRoot: roots.dataRoot, sourceId: id, fingerprint });
    if (intact && provider.remoteRevision(definition, { execFileSync }) === intact.commit) {
      return { ...SNAP(roots, id, env, now), id, previousCommit: intact.commit, commit: intact.commit, commitDate: intact.commitDate, changed: false, downloaded: false, versionId: versions.resolve(sourceDir).versionId, reason: 'The remote head equals the cached commit and the approved definition is unchanged.', documents: intact.documents, sections: intact.sections, bytes: intact.bytes };
    }
  }
  const staged = provider.fetch({ definition, base, dir: sourceDir, execFileSync });
  try {
    const index = buildIndex({ definition, fingerprint, commit: staged.commit, documents: staged.documents, readText: (rel) => cache.readDocument(staged.staged, rel) });
    writeJsonAtomic(cache.indexFile(staged.staged), index);
    const manifest = {
      schema: 'knowledge-cache/1', sourceId: id, projectKey: cache.projectKeyOf(roots.dataRoot), definitionSha256: fingerprint,
      repository: redactUrl(definition.repoUrl), branch: definition.branch, commit: staged.commit, commitDate: staged.commitDate,
      syncedAt: now.toISOString(), documents: staged.documents.length, sections: index.counts.sections, bytes: staged.bytes,
    };
    writeJsonAtomic(cache.manifestFile(staged.staged), manifest);
    const limit = definition.policy.maxCacheMb * 1024 * 1024;
    if (cache.dirSize(staged.staged) > limit) throw new KnowledgeSourceError(`The cache of "${id}" would exceed its limit (${definition.policy.maxCacheMb} MB). Nothing was stored.`, 'CACHE_LIMIT_EXCEEDED');
    const promoted = versions.promote({ base, dir: sourceDir, staged: staged.staged, commit: staged.commit, fingerprint, now, isIntact: (d) => Boolean(cacheIsIntact(d, { dataRoot: roots.dataRoot, sourceId: id, fingerprint })) });
    return { ...SNAP(roots, id, env, now), id, previousCommit: previous ? previous.commit : null, commit: staged.commit, commitDate: staged.commitDate, changed: !previous || previous.commit !== staged.commit, downloaded: true, versionId: promoted.versionId, documents: manifest.documents, sections: manifest.sections, bytes: manifest.bytes, skipped: staged.skipped };
  } catch (err) {
    cache.removeTree(base, staged.staged);
    throw err;
  }
}

/** Loads the cache of an approved source, with its capabilities. */
function load(roots, id, { env, run } = {}) {
  const src = open(roots, id, { env, run });
  const { manifest, index } = cache.openCache(src.dir, { dataRoot: roots.dataRoot, sourceId: id, fingerprint: src.fingerprint });
  return { ...src, manifest, index, caps: readCapabilities(src.dir, src.definition) };
}

function capabilities(roots, id, opts) {
  const { definition, caps } = load(roots, id, opts);
  const flag = (c) => caps[c].status;
  return {
    id,
    supported: {
      search: 'supported', context: 'supported', freshness: 'supported',
      identifiers: definition.identifierPatterns.length ? 'supported' : 'unsupported',
      entities: definition.aliases.length ? 'supported' : 'unsupported',
      'document-roles': definition.documentRoles.length ? 'supported' : 'unsupported',
      'scenario-suggestions': definition.documentRoles.some((r) => r.role === SCENARIO_ROLE) ? 'supported' : 'unsupported',
      'unverified-markers': definition.markers.inferred.length ? 'supported' : 'unsupported',
      'source-commits': flag('source-commits'), 'drift-list': flag('drift-list'),
      compare: 'supported', 'impact-categories': definition.impactCategories.length ? 'supported' : 'unsupported',
      ...Object.fromEntries(NOT_IMPLEMENTED.map((c) => [c, 'not-implemented'])),
    },
    note: 'A capability that is not "supported" is never inferred. Results simply do not carry that information.',
  };
}

/**
 * Freshness of a source. With `remote: true` it also asks the repository for its current head; if the
 * repository cannot be reached, the cached answer is still returned and marked as such.
 */
function freshness(roots, id, { env, execFileSync, remote = false, now = new Date(), run } = {}) {
  const { definition, manifest, index, caps } = load(roots, id, { env, run });
  let remoteCommit;
  let remoteError = null;
  if (remote) {
    try { remoteCommit = providerFor(definition.type).remoteRevision(definition, { execFileSync }); } catch (err) {
      if (!(err instanceof KnowledgeSourceError) || !['SOURCE_UNAVAILABLE', 'ACCESS_DENIED'].includes(err.code)) throw err;
      remoteCommit = null; remoteError = err.code;
    }
  }
  const source = sourceFreshness({ definition, manifest, capabilities: caps, index, now, remoteCommit });
  return { id, ...source, ...(remoteError ? { remoteError } : {}), flaggedDocumentPaths: caps['drift-list'].status === 'supported' ? caps['drift-list'].flagged : null };
}

function evidenceModeOf(value) {
  const mode = value === undefined || value === null ? 'section' : String(value);
  if (!EVIDENCE_MODES.includes(mode)) throw new KnowledgeSourceError(`--evidence must be one of: ${EVIDENCE_MODES.join(', ')}.`, 'INVALID_ARGUMENT');
  return mode;
}

const MAX_UNITS_PER_SECTION = 5;

/**
 * How many evidence units one section may contribute. Default 1 — the behaviour before this option existed. More than
 * one is only meaningful for unit evidence, so it is refused for section evidence rather than ignored.
 */
function unitsPerSectionOf(value, evidenceMode) {
  if (value === undefined || value === null) return 1;
  if (!Number.isInteger(value) || value < 1 || value > MAX_UNITS_PER_SECTION) throw new KnowledgeSourceError(`--units-per-section must be a whole number from 1 to ${MAX_UNITS_PER_SECTION}.`, 'INVALID_ARGUMENT');
  if (value > 1 && evidenceMode !== 'unit') throw new KnowledgeSourceError('--units-per-section above 1 needs --evidence unit.', 'INVALID_ARGUMENT');
  return value;
}

function itemsFor(src, hits, now, evidenceMode = 'section', unitsPerSection = 1) {
  const source = sourceFreshness({ definition: src.definition, manifest: src.manifest, capabilities: src.caps, now });
  const retrievedAt = now.toISOString();
  const itemOf = (h, line, extra = {}) => ({
    ...buildItem({ definition: src.definition, manifest: src.manifest, doc: h.doc, section: h.section, sectionText: h.text, focusTerms: h.matched, focusLine: line, evidenceMode, freshness: itemFreshness(source, src.caps, h.doc, { manifest: src.manifest, policy: src.definition.policy, now }), retrievedAt }),
    match: { score: h.score, terms: h.matched, why: h.why, line, ...extra },
  });
  if (unitsPerSection <= 1) return { source, items: hits.map((h) => itemOf(h, h.line)) };
  // Several units per section: the section's best lines, one per distinct unit, best first. Section order, then unit
  // order, is the search ranking; nothing here depends on the iteration order of anything else.
  const items = [];
  for (const h of hits) {
    const lines = h.lines && h.lines.length ? distinctFocusLines({ sectionText: h.text, section: h.section, candidates: h.lines, n: unitsPerSection }) : [h.line];
    lines.forEach((line, k) => items.push(itemOf(h, line, { unit: { rank: k + 1, of: lines.length } })));
  }
  return { source, items };
}

/**
 * Keyword search with metadata filters. Returns cited Knowledge Items.
 * @param {{terms: string[], path?: string[], entity?: string, identifierKind?: string, role?: string, kind?: string, top?: number}} query
 */
function search(roots, id, query = {}, { env, now = new Date(), run } = {}) {
  const terms = (query.terms || []).filter((t) => typeof t === 'string' && t.trim());
  if (!terms.length && !query.entity && !query.identifierKind && !query.role && !(query.path && query.path.length)) throw new KnowledgeSourceError('Give at least one search term or filter.', 'INVALID_ARGUMENT');
  const evidenceMode = evidenceModeOf(query.evidence);
  const unitsPerSection = unitsPerSectionOf(query.unitsPerSection, evidenceMode);
  const src = load(roots, id, { env, run });
  const hits = searchIndex(src.index, { ...query, terms, unitsPerSection }, (rel) => cache.readDocument(src.dir, rel));
  const { source, items } = itemsFor(src, hits, now, evidenceMode, unitsPerSection);
  return { notice: CONTENT_NOTICE, sourceId: id, snapshot: snapshotInfo(src), query: { ...query, terms }, freshness: { scope: 'repository', status: source.status, knowledgeCommit: source.knowledgeCommit, knowledgeCommitDate: source.knowledgeCommitDate, note: 'Each item carries its own document freshness.' }, count: items.length, items };
}

const scopeAllows = (definition, moduleName) => definition.scopes.modules.includes('*') || definition.scopes.modules.some((m) => m.toLowerCase() === String(moduleName).toLowerCase());

/**
 * Generic test context for a module, a feature, an identifier, or free terms.
 * Returns documented context, statements the source itself marks as unverified, and scenario suggestions
 * from documents the definition gave the "scenario-catalog" role. Nothing here is an expected result.
 */
function context(roots, id, request = {}, { env, now = new Date(), run } = {}) {
  const { module: moduleName, feature, identifier, terms = [], top = 8 } = request;
  const evidenceMode = evidenceModeOf(request.evidence);
  const unitsPerSection = unitsPerSectionOf(request.unitsPerSection, evidenceMode);
  if (!moduleName && !feature && !identifier && !terms.length) throw new KnowledgeSourceError('Give --module, --feature, --identifier or search terms.', 'INVALID_ARGUMENT');
  const src = load(roots, id, { env, run });
  if (moduleName && !scopeAllows(src.definition, moduleName)) throw new KnowledgeSourceError(`Knowledge source "${id}" is not approved for module "${moduleName}".`, 'SCOPE_NOT_ALLOWED');

  // Project names map to source entities only through the definition's aliases — never by guessing.
  const wanted = [moduleName && `module:${moduleName}`, feature && `feature:${feature}`].filter(Boolean).map((s) => s.toLowerCase());
  const mapped = src.definition.aliases.filter((a) => a.maps.some((m) => wanted.includes(m.toLowerCase())));
  // A mapped entity is looked for by every name its alias lists (they are alternative names for one thing),
  // and a section the index already tagged with that entity is boosted. Titles and headings count most:
  // a document about the entity outranks one that only mentions it.
  const names = mapped.flatMap((a) => [a.entity, ...a.terms]);
  const queryTerms = [...new Set([...terms, ...(identifier ? [identifier] : []), ...names, ...(mapped.length ? [] : [moduleName, feature].filter(Boolean))].map((t) => String(t).toLowerCase()))];
  const read = (rel) => cache.readDocument(src.dir, rel);
  const limit = Math.min(Math.max(Number.isInteger(top) ? top : 8, 1), 25);
  const ranking = { terms: queryTerms, mode: 'any', boostEntities: mapped.map((a) => a.entity), weights: CONTEXT_WEIGHTS, unitsPerSection };

  const general = searchIndex(src.index, { ...ranking, top: 50 }, read).filter((h) => !h.doc.roles.includes(SCENARIO_ROLE)).slice(0, limit);
  const hasScenarios = src.definition.documentRoles.some((r) => r.role === SCENARIO_ROLE);
  const scenarios = hasScenarios ? searchIndex(src.index, { ...ranking, role: SCENARIO_ROLE, top: limit }, read) : [];
  const { source, items } = itemsFor(src, general, now, evidenceMode, unitsPerSection);
  const suggestions = itemsFor(src, scenarios, now, evidenceMode, unitsPerSection).items.map((i) => ({ ...i, classification: 'Assumption', suggestion: 'Unverified scenario suggestion from a documented test catalogue. It may inform a coverage gap or an assumption-tagged case. It is never an expected result.' }));

  return {
    notice: CONTENT_NOTICE,
    sourceId: id,
    snapshot: snapshotInfo(src),
    request: { module: moduleName || null, feature: feature || null, identifier: identifier || null, terms },
    resolvedTerms: queryTerms,
    mapping: mapped.length ? { via: 'aliases', entities: mapped.map((a) => a.entity), names } : { via: 'keywords', note: 'No alias maps this module or feature to a source entity, so plain keywords were used. Treat the matches as low confidence.' },
    freshness: source,
    documentedContext: items.filter((i) => i.classification === 'Documented'),
    unverifiedStatements: items.filter((i) => i.classification !== 'Documented'),
    scenarioSuggestions: hasScenarios ? suggestions : { status: 'unsupported', note: 'This source defines no "scenario-catalog" documents.' },
    classifications: { used: ['Documented', 'Assumption'], neverSetHere: CLASSIFICATIONS.filter((c) => c === 'Verified' || c === 'Deployed'), note: 'Only platform evidence — an approved Finding or an execution result — can mark behaviour as Verified or Deployed.' },
    unsupported: NOT_IMPLEMENTED,
  };
}

/**
 * Bounded evidence read: the exact lines of one cached document of an approved source, with the same citation,
 * classification, freshness and sensitive-content protection a search item has. Never syncs and never writes.
 * @param {{path: string, lines: string, maxLines?: number, maxChars?: number}} request
 */
function read(roots, id, request = {}, { env, now = new Date(), run } = {}) {
  // The request is checked before the cache is touched, so a malformed one is refused without any cache access.
  plainRelativePath(request.path);
  parseLineRange(request.lines);
  const src = load(roots, id, { env, run });
  return { ...readEvidence(src, request, { readDocument: cache.readDocument, now }), snapshot: snapshotInfo(src) };
}

/**
 * Takes the text-free snapshot of the approved cache as it is now (see snapshots.js). Writes only inside the
 * source's own cache folder. Called after every sync; also callable on its own to establish a first baseline from
 * a cache that predates snapshots.
 */
function snapshot(roots, id, { env, now = new Date() } = {}) {
  const src = load(roots, id, { env });
  const snap = snapshots.buildSnapshot({ definition: src.definition, fingerprint: src.fingerprint, manifest: src.manifest, index: src.index, readText: (rel) => cache.readDocument(src.dir, rel), now });
  const res = snapshots.storeSnapshot({ base: src.base, dir: src.sourceDir, contentBytes: cache.contentBytes(src.dir), snapshot: snap, limitBytes: src.definition.policy.maxCacheMb * 1024 * 1024 });
  return { id, commit: snap.commit, definitionSha256: snap.definitionSha256, stored: res.stored, existing: Boolean(res.existing), removed: res.removed, retained: res.retained, ...(res.reason ? { reason: res.reason } : {}) };
}
function SNAP(roots, id, env, now) {
  try {
    const r = snapshot(roots, id, { env, now });
    return { snapshot: { stored: r.stored, existing: r.existing, removed: r.removed, retained: r.retained, ...(r.reason ? { reason: r.reason } : {}) } };
  } catch (err) { return { snapshot: { stored: false, reason: err.code || 'SNAPSHOT_FAILED' } }; }
}

/** The snapshots held for a source: commit, dates and the definition fingerprint each was taken under. */
function history(roots, id, { env } = {}) {
  const src = open(roots, id, { env });
  const list = snapshots.listSnapshots(src.sourceDir).filter((x) => !x.unreadable && x.sourceId === id && x.projectKey === cache.projectKeyOf(roots.dataRoot));
  return { id, approvedFingerprint: src.fingerprint, retainLimit: snapshots.RETAIN_DEFAULT, snapshots: list.map((x) => ({ commit: x.commit, commitDate: x.commitDate, takenAt: x.takenAt, definitionSha256: x.definitionSha256, comparable: x.definitionSha256 === src.fingerprint, bytes: x.bytes })) };
}

/**
 * Compares two snapshots of an approved source. `to` defaults to the snapshot of the cached version; `from` to the
 * newest earlier snapshot taken under the same approved definition. Snapshots taken under another definition are
 * never compared (SNAPSHOT_FINGERPRINT_MISMATCH). With no earlier snapshot the answer is NO_BASELINE — no history
 * is ever invented.
 */
function compare(roots, id, { from, to, env } = {}) {
  const src = open(roots, id, { env });
  const all = snapshots.listSnapshots(src.sourceDir).filter((x) => !x.unreadable && x.sourceId === id && x.projectKey === cache.projectKeyOf(roots.dataRoot));
  const pick = (ref, label) => {
    const hits = all.filter((x) => x.commit.startsWith(String(ref)));
    if (!hits.length) throw new KnowledgeSourceError(`No snapshot of commit "${ref}" (${label}) is held for "${id}".`, 'NO_BASELINE');
    return hits.find((x) => x.definitionSha256 === src.fingerprint) || hits[0];
  };
  let toRef;
  if (to) toRef = pick(to, 'to');
  else {
    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(cache.manifestFile(src.dir), 'utf8')); } catch { /* none */ }
    toRef = all.find((x) => manifest && x.commit === manifest.commit && x.definitionSha256 === src.fingerprint);
    if (!toRef) throw new KnowledgeSourceError(`No snapshot of the cached version of "${id}" under the approved definition. Run sync (or snapshot) first.`, 'NO_BASELINE');
  }
  let fromRef;
  if (from) fromRef = pick(from, 'from');
  else {
    fromRef = all.find((x) => x !== toRef && x.definitionSha256 === toRef.definitionSha256 && x.takenAt < toRef.takenAt);
    if (!fromRef) {
      const other = all.filter((x) => x !== toRef && x.definitionSha256 !== toRef.definitionSha256).length;
      throw new KnowledgeSourceError(`No earlier snapshot of "${id}" under the approved definition, so there is no baseline to compare with.${other ? ` ${other} older snapshot(s) were taken under a different definition and are never compared.` : ''}`, 'NO_BASELINE');
    }
  }
  if (fromRef.definitionSha256 !== src.fingerprint || toRef.definitionSha256 !== src.fingerprint) {
    throw new KnowledgeSourceError(`Only snapshots taken under the currently approved definition (${src.fingerprint.slice(0, 12)}) are compared; this pair was taken under ${fromRef.definitionSha256.slice(0, 12)} and ${toRef.definitionSha256.slice(0, 12)}.`, 'SNAPSHOT_FINGERPRINT_MISMATCH');
  }
  return compareSnapshots(src.definition, snapshots.loadSnapshot(fromRef.file), snapshots.loadSnapshot(toRef.file));
}

function unsupported(name) {
  return () => { throw new KnowledgeSourceError(`"${name}" is not implemented in this version of the Knowledge Engine. No result is inferred.`, 'CAPABILITY_UNSUPPORTED'); };
}

// Lifecycle (autoSync.js) is loaded on first use: it needs this module, and this module re-exports it.
const lazy = (name) => (...args) => require('./autoSync')[name](...args);

module.exports = {
  register, approve, unregister, list, validateAccess, sync, cacheStatus, syncAll: lazy('syncAll'), ensureRunSync: lazy('ensureRunSync'), prepareRun: lazy('prepareRun'), freshness, capabilities, search, context, read,
  compare, history, snapshot, relationships: unsupported('relationships'), impactCandidates: unsupported('impact-candidates'),
  KnowledgeSourceError, UNAVAILABLE_CODES, NOT_IMPLEMENTED, SCENARIO_ROLE,
  registry, cache, gitSource, versions, runPins,
};
