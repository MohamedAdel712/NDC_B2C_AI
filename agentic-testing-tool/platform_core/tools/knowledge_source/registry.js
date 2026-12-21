'use strict';

// The project's registry of external knowledge sources.
//
// It lives in the project's own data root (`<dataRoot>/knowledge_base/knowledge_sources.json`), so one
// project can never see another project's sources. A source is usable only after a named human approved
// the exact definition: the approval stores the definition's sha256, and any later edit to the definition
// changes that fingerprint and makes the approval stale.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { writeJsonAtomic, withFileLock } = require('../run_manager/atomicFile');
const { KnowledgeSourceError, redactUrl } = require('./errors');
const { assertSafeRelative } = require('./glob');

const SCHEMA = 'knowledge-sources/1';
const SOURCE_TYPES = Object.freeze(['git-markdown']);
const METADATA_CAPABILITIES = Object.freeze(['source-commits', 'drift-list']);
const METADATA_TYPES = Object.freeze({ 'source-commits': 'json-map', 'drift-list': 'markdown-table' });
const LIMITS = Object.freeze({
  excerptDefault: 300, excerptMax: 1000,
  cacheMbDefault: 200, cacheMbMax: 2048,
  warnDaysDefault: 10, staleDaysDefault: 21,
  maxPatterns: 40, maxAliases: 500, maxRegexLength: 200,
});
const DEFINITION_KEYS = ['id', 'type', 'repoUrl', 'branch', 'include', 'exclude', 'scopes', 'identifierPatterns', 'aliases', 'documentRoles', 'markers', 'metadataFiles', 'policy', 'impactCategories'];
// Categories a knowledge change can be given from configuration. "assumption" (an unverified marker was added or
// removed) and "documentation-only" (nothing else applies) are decided by the engine itself, never configured.
const IMPACT_CATEGORIES = Object.freeze(['api-contract', 'business-rule', 'integration', 'historical']);

const bad = (msg) => new KnowledgeSourceError(msg, 'INVALID_DEFINITION');
const isPlain = (v) => v && typeof v === 'object' && !Array.isArray(v);
const strList = (v, what, { min = 0, max = 200 } = {}) => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length < min || v.length > max || v.some((x) => typeof x !== 'string' || !x.trim())) throw bad(`${what} must be a list of ${min ? 'at least one ' : ''}non-empty strings.`);
  return v.map((x) => x.trim());
};
const intIn = (v, dflt, lo, hi, what) => {
  if (v === undefined) return dflt;
  if (!Number.isInteger(v) || v < lo || v > hi) throw bad(`${what} must be a whole number from ${lo} to ${hi}.`);
  return v;
};

function registryFile(dataRoot) { return path.join(dataRoot, 'knowledge_base', 'knowledge_sources.json'); }

function readRegistry(dataRoot) {
  let raw;
  try { raw = fs.readFileSync(registryFile(dataRoot), 'utf8'); } catch { return { schema: SCHEMA, sources: [] }; }
  let parsed;
  try { parsed = JSON.parse(raw.replace(/^﻿/, '')); } catch { throw new KnowledgeSourceError('The knowledge source registry is not valid JSON. It is written only through this tool; restore it from git.', 'REGISTRY_INVALID'); }
  if (!isPlain(parsed) || parsed.schema !== SCHEMA || !Array.isArray(parsed.sources)) throw new KnowledgeSourceError('The knowledge source registry has an unknown shape.', 'REGISTRY_INVALID');
  return parsed;
}

/** A repository URL the tool may read: https, ssh, or scp-style. A local path only under the Node test runner. */
function assertRepoUrl(url) {
  const u = String(url ?? '').trim();
  if (!u || u.length > 500 || /[\s\0]/.test(u) || u.startsWith('-')) throw bad('repoUrl is required and must not contain spaces or start with "-".');
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/@]*:[^/@]*@/i.test(u) || /^https?:\/\/[^/@]+@/i.test(u)) throw bad('repoUrl must not contain a user name, password or token. Git authentication comes from the machine\'s existing configuration.');
  if (/^https:\/\/[^/\s]+\/\S+$/i.test(u) || /^ssh:\/\/([^/@\s]+@)?[^/\s]+\/\S+$/i.test(u) || /^[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+:[^\s:]+$/.test(u)) return u;
  if (process.env.NODE_TEST_CONTEXT && path.isAbsolute(u)) return u; // fixture repositories, tests only
  throw bad('repoUrl must be an https:// or ssh:// Git URL. Other transports (file, git, ext, http) are refused.');
}

function compileRegex(src, what) {
  if (typeof src !== 'string' || !src || src.length > LIMITS.maxRegexLength) throw bad(`${what} must be a regular expression of at most ${LIMITS.maxRegexLength} characters.`);
  try { return new RegExp(src, 'g'); } catch { throw bad(`${what} is not a valid regular expression.`); }
}

/**
 * Validates a source definition and returns its normalized form (defaults filled in, keys in a fixed order).
 * Everything project-specific is data here; the engine holds no project term.
 */
function normalizeDefinition(input) {
  if (!isPlain(input)) throw bad('A source definition must be a JSON object.');
  const unknown = Object.keys(input).filter((k) => !DEFINITION_KEYS.includes(k) && k !== 'approval' && k !== 'registered');
  if (unknown.length) throw bad(`Unknown key(s) in the source definition: ${unknown.join(', ')}.`);

  const id = String(input.id ?? '');
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(id)) throw bad('id must be 2-48 characters: lowercase letters, digits and hyphens, starting with a letter or digit.');
  const type = input.type ?? 'git-markdown';
  if (!SOURCE_TYPES.includes(type)) throw bad(`type must be one of: ${SOURCE_TYPES.join(', ')}.`);
  const repoUrl = assertRepoUrl(input.repoUrl);
  const branch = String(input.branch ?? '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(branch) || branch.includes('..') || branch.endsWith('/') || branch.endsWith('.lock')) throw bad('branch is required and must be a plain branch name.');

  const include = strList(input.include, 'include', { min: 1 }).map((g) => assertSafeRelative(g, 'An include pattern'));
  const exclude = strList(input.exclude, 'exclude').map((g) => assertSafeRelative(g, 'An exclude pattern'));

  const scopes = { modules: ['*'] };
  if (input.scopes !== undefined) {
    if (!isPlain(input.scopes)) throw bad('scopes must be an object.');
    scopes.modules = strList(input.scopes.modules ?? ['*'], 'scopes.modules', { min: 1 });
  }

  const identifierPatterns = (input.identifierPatterns ?? []);
  if (!Array.isArray(identifierPatterns) || identifierPatterns.length > LIMITS.maxPatterns) throw bad(`identifierPatterns must be a list of at most ${LIMITS.maxPatterns} entries.`);
  const patterns = identifierPatterns.map((p, i) => {
    if (!isPlain(p) || !/^[a-z][a-z0-9-]{0,39}$/.test(String(p.kind ?? ''))) throw bad(`identifierPatterns[${i}].kind must be a short lowercase name.`);
    compileRegex(p.regex, `identifierPatterns[${i}].regex`);
    const confidence = p.confidence ?? 'high';
    if (!['high', 'medium', 'low'].includes(confidence)) throw bad(`identifierPatterns[${i}].confidence must be high, medium or low.`);
    return { kind: p.kind, regex: p.regex, confidence };
  });

  const aliasesIn = input.aliases ?? [];
  if (!Array.isArray(aliasesIn) || aliasesIn.length > LIMITS.maxAliases) throw bad(`aliases must be a list of at most ${LIMITS.maxAliases} entries.`);
  const aliases = aliasesIn.map((a, i) => {
    if (!isPlain(a) || !/^[A-Za-z0-9][A-Za-z0-9 _.:-]{0,79}$/.test(String(a.entity ?? ''))) throw bad(`aliases[${i}].entity must be a short name.`);
    const terms = strList(a.terms, `aliases[${i}].terms`, { min: 1, max: 50 });
    const maps = strList(a.maps === undefined ? [] : [].concat(a.maps), `aliases[${i}].maps`, { max: 20 });
    if (maps.some((m) => !/^(module|feature|component):[A-Za-z0-9][A-Za-z0-9 _.+-]{0,79}$/.test(m))) throw bad(`aliases[${i}].maps entries must look like "module:<name>", "feature:<name>" or "component:<name>".`);
    return { entity: a.entity, terms, maps };
  });

  const rolesIn = input.documentRoles ?? [];
  if (!Array.isArray(rolesIn) || rolesIn.length > 40) throw bad('documentRoles must be a list of at most 40 entries.');
  const documentRoles = rolesIn.map((r, i) => {
    if (!isPlain(r) || !/^[a-z][a-z0-9-]{0,39}$/.test(String(r.role ?? ''))) throw bad(`documentRoles[${i}].role must be a short lowercase name.`);
    return { role: r.role, paths: strList(r.paths, `documentRoles[${i}].paths`, { min: 1 }).map((g) => assertSafeRelative(g, 'A documentRoles path')) };
  });

  const markers = { inferred: [], generated: [] };
  if (input.markers !== undefined) {
    if (!isPlain(input.markers)) throw bad('markers must be an object.');
    markers.inferred = strList(input.markers.inferred, 'markers.inferred', { max: 20 });
    markers.generated = strList(input.markers.generated, 'markers.generated', { max: 20 });
  }

  const metaIn = input.metadataFiles ?? [];
  if (!Array.isArray(metaIn) || metaIn.length > METADATA_CAPABILITIES.length) throw bad('metadataFiles must be a list with at most one entry per capability.');
  const seen = new Set();
  const metadataFiles = metaIn.map((m, i) => {
    if (!isPlain(m) || !METADATA_CAPABILITIES.includes(m.capability)) throw bad(`metadataFiles[${i}].capability must be one of: ${METADATA_CAPABILITIES.join(', ')}.`);
    if (seen.has(m.capability)) throw bad(`metadataFiles lists the capability "${m.capability}" twice.`);
    seen.add(m.capability);
    const type = m.type ?? METADATA_TYPES[m.capability];
    if (type !== METADATA_TYPES[m.capability]) throw bad(`metadataFiles[${i}].type must be "${METADATA_TYPES[m.capability]}" for the capability "${m.capability}".`);
    const out = { capability: m.capability, path: assertSafeRelative(m.path, 'A metadataFiles path'), type };
    if (type === 'markdown-table') {
      if (typeof m.keyColumn !== 'string' || !m.keyColumn.trim()) throw bad(`metadataFiles[${i}].keyColumn is required for a markdown-table.`);
      out.keyColumn = m.keyColumn.trim();
    }
    return out;
  });

  const catIn = input.impactCategories ?? [];
  if (!Array.isArray(catIn) || catIn.length > 20) throw bad('impactCategories must be a list of at most 20 entries.');
  const impactCategories = catIn.map((c, i) => {
    if (!isPlain(c) || !IMPACT_CATEGORIES.includes(c.category)) throw bad(`impactCategories[${i}].category must be one of: ${IMPACT_CATEGORIES.join(', ')}.`);
    const when = c.when ?? {};
    if (!isPlain(when) || Object.keys(when).some((k) => !['roles', 'identifierKinds', 'paths'].includes(k))) throw bad(`impactCategories[${i}].when may only hold roles, identifierKinds and paths.`);
    const out = {
      category: c.category,
      when: {
        roles: strList(when.roles, `impactCategories[${i}].when.roles`, { max: 20 }),
        identifierKinds: strList(when.identifierKinds, `impactCategories[${i}].when.identifierKinds`, { max: 20 }),
        paths: strList(when.paths, `impactCategories[${i}].when.paths`, { max: 20 }).map((g) => assertSafeRelative(g, 'An impactCategories path')),
      },
    };
    if (!out.when.roles.length && !out.when.identifierKinds.length && !out.when.paths.length) throw bad(`impactCategories[${i}].when needs at least one of roles, identifierKinds or paths.`);
    return out;
  });

  const p = input.policy ?? {};
  if (!isPlain(p)) throw bad('policy must be an object.');
  if (p.sync !== undefined && p.sync !== 'manual') throw bad('policy.sync supports only "manual". It describes the definition only: approved sources are checked once per run when Stage 1 starts (autoSync.js), without any change to the definition or its approval.');
  const warnAfterDays = intIn(p.warnAfterDays, LIMITS.warnDaysDefault, 1, 3650, 'policy.warnAfterDays');
  const staleAfterDays = intIn(p.staleAfterDays, Math.max(LIMITS.staleDaysDefault, warnAfterDays), 1, 3650, 'policy.staleAfterDays');
  if (staleAfterDays < warnAfterDays) throw bad('policy.staleAfterDays must not be smaller than policy.warnAfterDays.');
  const policy = {
    sync: 'manual', warnAfterDays, staleAfterDays,
    maxExcerptChars: intIn(p.maxExcerptChars, LIMITS.excerptDefault, 0, LIMITS.excerptMax, 'policy.maxExcerptChars'),
    maxCacheMb: intIn(p.maxCacheMb, LIMITS.cacheMbDefault, 1, LIMITS.cacheMbMax, 'policy.maxCacheMb'),
  };

  return { id, type, repoUrl, branch, include, exclude, scopes, identifierPatterns: patterns, aliases, documentRoles, markers, metadataFiles, policy, impactCategories };
}

/** sha256 of the normalized definition — the thing a human approves. */
function fingerprintOf(definition) {
  const ordered = {};
  for (const k of DEFINITION_KEYS) ordered[k] = definition[k];
  // A definition that configures no impact categories keeps exactly the fingerprint it had before the key existed,
  // so adding the capability never makes an existing approval stale.
  if (!ordered.impactCategories || !ordered.impactCategories.length) delete ordered.impactCategories;
  return crypto.createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

const definitionOf = (entry) => { const d = {}; for (const k of DEFINITION_KEYS) d[k] = entry[k]; return d; };
const requireName = (v, flag) => { if (typeof v !== 'string' || !v.trim()) throw new KnowledgeSourceError(`${flag} "<name>" is required: a named human registers and approves every source.`, 'INVALID_ARGUMENT'); return v.trim(); };

function mutate(dataRoot, fn) {
  const file = registryFile(dataRoot);
  return withFileLock(`${file}.lock`, () => {
    const reg = readRegistry(dataRoot);
    const out = fn(reg);
    reg.sources.sort((a, b) => a.id.localeCompare(b.id));
    writeJsonAtomic(file, reg);
    return out;
  });
}

/** Records (or replaces) a definition as proposed. Replacing a definition always drops its approval. */
function registerSource(dataRoot, input, { by, now = new Date() } = {}) {
  const who = requireName(by, '--by');
  const definition = normalizeDefinition(input);
  return mutate(dataRoot, (reg) => {
    const entry = { ...definition, registered: { by: who, at: now.toISOString() }, approval: null };
    const i = reg.sources.findIndex((s) => s.id === definition.id);
    if (i >= 0) reg.sources[i] = entry; else reg.sources.push(entry);
    return describe(entry);
  });
}

/** A named human approves the exact definition on file. `fingerprint`, when given, must match it. */
function approveSource(dataRoot, id, { by, reason, fingerprint, now = new Date() } = {}) {
  const who = requireName(by, '--approved-by');
  const why = requireName(reason, '--reason');
  return mutate(dataRoot, (reg) => {
    const entry = reg.sources.find((s) => s.id === id);
    if (!entry) throw new KnowledgeSourceError(`No knowledge source "${id}" is registered for this project.`, 'SOURCE_NOT_REGISTERED');
    const actual = fingerprintOf(normalizeDefinition(definitionOf(entry)));
    if (fingerprint && fingerprint !== actual) throw new KnowledgeSourceError('The fingerprint given does not match the definition on file. Review the current definition and approve that one.', 'FINGERPRINT_MISMATCH');
    entry.approval = { by: who, at: now.toISOString(), reason: why, definitionSha256: actual };
    return describe(entry);
  });
}

/** Removes a source from the registry. The caller removes its cache first (index.js `unregister`). */
function removeSource(dataRoot, id, { by, reason } = {}) {
  requireName(by, '--by');
  requireName(reason, '--reason');
  return mutate(dataRoot, (reg) => {
    const i = reg.sources.findIndex((s) => s.id === id);
    if (i < 0) throw new KnowledgeSourceError(`No knowledge source "${id}" is registered for this project.`, 'SOURCE_NOT_REGISTERED');
    reg.sources.splice(i, 1);
    return { id, removed: true };
  });
}

function getSource(dataRoot, id) {
  const entry = readRegistry(dataRoot).sources.find((s) => s.id === id);
  if (!entry) throw new KnowledgeSourceError(`No knowledge source "${id}" is registered for this project.`, 'SOURCE_NOT_REGISTERED');
  return entry;
}

/**
 * The only way the rest of the tool obtains a usable source: registered, approved by a named human,
 * and unchanged since that approval. Returns the normalized definition plus its fingerprint.
 */
function requireApproved(dataRoot, id) {
  const entry = getSource(dataRoot, id);
  const definition = normalizeDefinition(definitionOf(entry));
  const fingerprint = fingerprintOf(definition);
  if (!entry.approval || !entry.approval.by || !entry.approval.definitionSha256) throw new KnowledgeSourceError(`Knowledge source "${id}" is registered but not approved. A named human approves it: approve --source ${id} --approved-by "<name>" --reason "..."`, 'SOURCE_NOT_APPROVED');
  if (entry.approval.definitionSha256 !== fingerprint) throw new KnowledgeSourceError(`The definition of knowledge source "${id}" changed after it was approved. It must be approved again before any access.`, 'APPROVAL_STALE');
  return { definition, fingerprint, approval: entry.approval };
}

/** A safe, printable summary of a registry entry (URL credentials can never be present, but redact anyway). */
function describe(entry) {
  const definition = normalizeDefinition(definitionOf(entry));
  const fingerprint = fingerprintOf(definition);
  const a = entry.approval;
  const status = !a ? 'proposed' : a.definitionSha256 === fingerprint ? 'approved' : 'approval-stale';
  return { id: definition.id, type: definition.type, repoUrl: redactUrl(definition.repoUrl), branch: definition.branch, include: definition.include, exclude: definition.exclude, fingerprint, status, approvedBy: a ? a.by : null, approvedAt: a ? a.at : null };
}

const listSources = (dataRoot) => readRegistry(dataRoot).sources.map(describe);

module.exports = {
  SCHEMA, SOURCE_TYPES, METADATA_CAPABILITIES, LIMITS, IMPACT_CATEGORIES,
  registryFile, readRegistry, normalizeDefinition, fingerprintOf, assertRepoUrl,
  registerSource, approveSource, removeSource, getSource, requireApproved, listSources, describe,
};
