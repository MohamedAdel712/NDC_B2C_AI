'use strict';

// The Stage 1 retrieval evidence check — one part of the existing approval check (readiness.js), never a gate of its own.
//
// SKILL.md §7 Rule 15 tells the Project Context stage to query every approved Knowledge Source once per module: one `context`
// query, then targeted `search` and bounded `read` queries, each run with `--run <run folder>` so it reads the run's pinned
// snapshot (Rule 16), each recorded in the Project Context's Retrieval record. Until now nothing checked that any of that
// happened. This module reads what the platform itself recorded — the run's tool spans in ObservabilityEvents.jsonl, written by
// knowledge_source/cli.js (telemetry.js) — and compares it with the Retrieval record the stage wrote.
//
// What it verifies (and only this; every number is a limit Rule 15 already states):
//   1. each (module, usable source) has at least one COMPLETED `context` query that used the run's pinned snapshot and
//      `--evidence unit`; zero results is a successful retrieval;
//   2. a query counts only if it names this run (the stream is the run's own), used the pinned snapshot, and used the version the
//      run pins NOW — a query on an older pin (before --refresh-knowledge) or on no pin is not evidence;
//   3. the Retrieval record's "Queries" rows match the counted calls: per source and kind (context, search, read) the same
//      number, in order, with the same outcome and item count, and — for a search — the same terms (compared by hash);
//   4. every `read` passed `--max-lines 20` or less, and the hard ceilings (40 queries, 20 reads per module) hold.
//
// What it does not verify (stated limits): that the questions asked were the right ones, that every open question got a gap
// search, the 12-item cap, the discard record, or that the Supporting Knowledge section's text follows the retrieved items.
// Those stay instructions to the skill, reviewed by the human at the approval gate.
//
// Source policy is unchanged: a source that is unavailable, skipped, unsupported or not approved for a module is a warning
// elsewhere (readiness.js) and requires nothing here. Knowledge stays supporting evidence; the PRD still governs.

const crypto = require('crypto');
const registry = require('./registry');
const runPins = require('./runPin');
const recorder = require('../observability/recorder');

const TOOL_PREFIX = 'knowledge_source.';
const KINDS = Object.freeze(['context', 'search', 'read']);
const MAX_LINES = 20; // Rule 15: every Stage 1 knowledge read passes --max-lines 20
const CEILING = Object.freeze({ queries: 40, reads: 20 }); // Rule 15: hard ceiling per module
/** A failed query with one of these codes is the existing "unavailable source" policy (Rule 16): recorded, never blocking. */
const TOLERATED_FAILURES = Object.freeze(['SNAPSHOT_PIN_UNAVAILABLE', 'RUN_SYNC_MISSING', 'SOURCE_UNAVAILABLE', 'ACCESS_DENIED', 'SCOPE_NOT_ALLOWED', 'CACHE_MISSING', 'CACHE_STALE_DEFINITION']);
const BOOLEAN_FLAGS = new Set(['json', 'remote', 'force']);

const norm = (s) => String(s === undefined || s === null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');

/** A stable hash of search terms: case, spacing and quoting do not change it. The terms themselves are never stored. */
function termsSha256(terms) {
  const text = (terms || []).map((t) => String(t)).join(' ').toLowerCase().split(/\s+/).filter(Boolean).join(' ');
  return crypto.createHash('sha256').update(text).digest('hex');
}

/** The knowledge tool spans a run's stream holds: one entry per closed span, from the closing event, in order. */
function collectSpans(events) {
  const opened = new Set();
  const spans = [];
  for (const e of events) {
    if (typeof e.tool !== 'string' || !e.tool.startsWith(TOOL_PREFIX)) continue;
    if (e.type === 'TOOL_STARTED') { opened.add(e.spanId); continue; }
    if (e.type !== 'TOOL_COMPLETED' && e.type !== 'TOOL_FAILED') continue;
    if (!opened.has(e.spanId)) continue;
    const kind = e.tool.slice(TOOL_PREFIX.length);
    if (!KINDS.includes(kind)) continue;
    spans.push({ kind, seq: e.seq, spanId: e.spanId, failed: e.type === 'TOOL_FAILED', count: Number.isInteger(e.count) ? e.count : null, errorType: e.errorType || null, meta: e.metadata && typeof e.metadata === 'object' ? e.metadata : {} });
  }
  return spans;
}

// ---------------------------------------------------------------------------------------------
// The Retrieval record's Queries table
// ---------------------------------------------------------------------------------------------

const cleanCell = (c) => String(c || '').trim();
const cellsOf = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map(cleanCell);

/** Splits a command cell like the shell does: whitespace-separated, with single or double quotes grouping words. */
function tokenize(text) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

/** The positional terms of a recorded command cell, parsed the way cli.js parses its arguments. null when it cannot be known. */
function termsOfCommand(cell) {
  const text = String(cell).replace(/`/g, '');
  if (/…|\.\.\./.test(text)) return null; // the writer shortened the command: its terms cannot be compared
  const tokens = tokenize(text);
  const at = tokens.findIndex((t) => KINDS.includes(t));
  if (at < 0) return null;
  const terms = [];
  for (let i = at + 1; i < tokens.length; i += 1) {
    if (tokens[i].startsWith('--')) {
      const flag = tokens[i].slice(2);
      if (!BOOLEAN_FLAGS.has(flag) && tokens[i + 1] !== undefined && !tokens[i + 1].startsWith('--')) i += 1;
    } else terms.push(tokens[i]);
  }
  return terms;
}

/**
 * The rows of the "Queries" table of a Project Context. Stop and Totals rows are bookkeeping, not calls, and are skipped.
 * @returns {{found: boolean, rows: {source: string, kind: string, query: string, result: string, items: number|null, terms: string[]|null}[]}}
 */
function parseQueries(text) {
  const lines = String(text).split(/\r?\n/);
  const at = lines.findIndex((l) => /^#{2,6}\s*Queries\s*$/i.test(l.trim()));
  if (at < 0) return { found: false, rows: [] };
  const rows = [];
  for (let i = at + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (/^#{1,6}\s/.test(l)) break;
    if (!/^\s*\|/.test(l) || /^\s*\|?\s*:?-{2,}/.test(l)) continue;
    const [source, query, , result, items] = cellsOf(l);
    if (!source || /^source$/i.test(source) || /^\{\{/.test(source)) continue;
    const q = String(query || '').replace(/`/g, '').trim();
    const kind = KINDS.find((k) => new RegExp(`^${k}(\\s|$)`, 'i').test(q));
    if (!kind) continue; // Stop, Totals, or a placeholder
    const n = /^\d+$/.test(String(items || '').trim()) ? Number(String(items).trim()) : null;
    rows.push({ source, kind, query: q, result: String(result || ''), items: n, terms: termsOfCommand(query) });
  }
  return { found: true, rows };
}

/** The module (and Feature) a Project Context file belongs to, from its place in the data folder; null when it is not in one. */
function scopeOfFile(file) {
  const f = /modules[\\/]([^\\/]+)[\\/]features[\\/]([^\\/]+)[\\/]/i.exec(file);
  if (f) return { module: f[1], feature: f[2] };
  const m = /modules[\\/]([^\\/]+)[\\/]/i.exec(file);
  return m ? { module: m[1], feature: null } : null;
}

function moduleAllowed(definition, moduleName) {
  const mods = (definition && definition.scopes && definition.scopes.modules) || ['*'];
  return mods.includes('*') || mods.some((m) => norm(m) === norm(moduleName));
}

// ---------------------------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------------------------

/**
 * @param {{dataRoot: string, run: string, doc: object, usable: {id: string, status: string, commit: string|null}[],
 *          contexts: {file: string, text: string}[], events?: object[]}} o
 * `doc` is the run's sync record; `usable` the recorded sources that left the run with an intact, approved snapshot.
 * @returns {{blockers: string[], warnings: string[], summary: object[]}}
 */
function evaluate({ dataRoot, run, doc, usable, contexts, events }) {
  const out = { blockers: [], warnings: [], summary: [] };
  const block = (m) => out.blockers.push(m);
  const warn = (m) => out.warnings.push(m);
  if (!usable.length) return out;

  let stream = events;
  if (!stream) {
    const read = recorder.readEvents({ runFolder: run, dataRoot });
    stream = read.events;
    if (!read.ok) warn(`The run's telemetry stream has ${read.problems.length} problem(s); only its valid events were used (${read.problems[0]}).`);
  }
  const spans = collectSpans(stream);
  const how = (id, mod) => `node platform_core/tools/knowledge_source/cli.js context --source ${id}${mod ? ` --module ${mod}` : ''} --run ${run} --evidence unit`;

  const scopes = contexts.map((c) => ({ ...c, scope: scopeOfFile(c.file), parsed: parseQueries(c.text) }));
  const single = scopes.length === 1;

  // A Queries row can only name a source this run recorded.
  for (const t of scopes) {
    const named = new Set();
    for (const r of t.parsed.rows) {
      if (named.has(norm(r.source)) || Object.keys(doc.sources).some((id) => norm(id) === norm(r.source))) continue;
      named.add(norm(r.source));
      block(`The Project Context of "${t.scope ? t.scope.module : t.file}" has a Queries row for source "${r.source}", which this run did not record.`);
    }
  }

  for (const s of usable) {
    const pin = doc.sources[s.id];
    let definition = null;
    try { definition = registry.requireApproved(dataRoot, s.id).definition; } catch { /* readiness already reported it */ }

    // Every call this source received in this run, sorted into what counts as evidence and what does not.
    const mine = spans.filter((x) => String(x.meta.sourceId) === s.id);
    const counted = [];
    let unpinned = 0; let stale = 0; let notUnit = 0; let wideRead = 0;
    for (const x of mine) {
      if (!x.failed) {
        if (x.meta.snapshotMode !== 'pinned') { unpinned += 1; continue; }
        if (x.meta.versionId !== pin.versionId) { stale += 1; continue; }
        if ((x.kind === 'search' || x.kind === 'context') && x.meta.evidence !== 'unit') { notUnit += 1; continue; }
        if (x.kind === 'read' && !(Number.isInteger(x.meta.maxLines) && x.meta.maxLines <= MAX_LINES)) { wideRead += 1; continue; }
      }
      counted.push(x);
    }
    if (unpinned) warn(`Source "${s.id}": ${unpinned} knowledge call(s) in this run did not use its pinned snapshot (no valid --run). They are not evidence for this stage.`);
    if (stale) warn(`Source "${s.id}": ${stale} knowledge call(s) used a snapshot other than the one this run pins now (an earlier pin). They are not evidence; query again.`);
    if (notUnit) warn(`Source "${s.id}": ${notUnit} search/context call(s) ran without --evidence unit. Rule 15 does not count them; they are not evidence.`);
    if (wideRead) warn(`Source "${s.id}": ${wideRead} read(s) did not pass --max-lines ${MAX_LINES} (or less). Rule 15 does not count them.`);

    const targets = scopes.length ? scopes : [{ file: null, text: '', scope: null, parsed: { found: false, rows: [] } }];
    for (const t of targets) {
      const mod = t.scope ? t.scope.module : null;
      const label = mod || (t.file ? t.file : 'this run');
      if (mod && definition && !moduleAllowed(definition, mod)) { out.summary.push({ source: s.id, module: mod, required: false, note: 'source not approved for this module' }); continue; }

      const mine2 = counted.filter((x) => {
        const m = x.meta.module;
        if (!mod) return true;
        if (m === undefined || m === null || m === '') return single; // unattributed: only unambiguous in a one-module run
        if (norm(m) !== norm(mod)) return false;
        const f = x.meta.feature;
        return !(t.scope && t.scope.feature && f && norm(f) !== norm(t.scope.feature));
      });
      const ctx = mine2.filter((x) => x.kind === 'context');
      const done = ctx.filter((x) => !x.failed);
      const entry = { source: s.id, module: mod, required: true, context: done.length, search: 0, read: 0, failed: mine2.filter((x) => x.failed).length };

      if (!done.length) {
        const tolerated = ctx.filter((x) => x.failed && TOLERATED_FAILURES.includes(x.errorType));
        if (tolerated.length) warn(`Source "${s.id}", module "${label}": the context query failed (${tolerated[0].errorType}); it is recorded and no knowledge was retrieved from this source.`);
        else block(`Source "${s.id}", module "${label}": no completed context query that used this run's pinned snapshot with --evidence unit. Synchronization alone is not retrieval (Rule 15). Run: ${how(s.id, mod)}`);
      }

      // The unattributed calls of a multi-module run cannot be placed in any module's record.
      if (mod && !single) {
        const loose = counted.filter((x) => !x.meta.module).length;
        if (loose) warn(`Source "${s.id}": ${loose} call(s) carry no --module, so they cannot be matched to a module's Retrieval record. Pass --module <slug> on search and read in a multi-module run.`);
      }

      if (t.file) {
        const rows = t.parsed.rows.filter((r) => norm(r.source) === norm(s.id));
        if (!t.parsed.found) {
          block(`The Project Context of "${label}" has no "Queries" table in its Retrieval record. It must list every knowledge query this stage made for source "${s.id}" (this run made ${mine2.length}).`);
        } else {
          for (const kind of KINDS) {
            const calls = mine2.filter((x) => x.kind === kind).sort((a, b) => a.seq - b.seq);
            const recorded = rows.filter((r) => r.kind === kind);
            entry[kind === 'context' ? 'context' : kind] = calls.filter((x) => !x.failed).length;
            if (calls.length !== recorded.length) { block(`The Retrieval record of "${label}" lists ${recorded.length} ${kind} row(s) for source "${s.id}", but this run's telemetry holds ${calls.length} counted ${kind} call(s). The record must match the calls actually made.`); continue; }
            calls.forEach((call, i) => {
              const row = recorded[i];
              const okRow = /^\s*ok\b/i.test(row.result);
              if (call.failed) {
                if (okRow || !(call.errorType && row.result.toUpperCase().includes(call.errorType))) block(`The Retrieval record of "${label}": ${kind} row ${i + 1} for source "${s.id}" says "${row.result || '—'}", but the call failed with ${call.errorType}.`);
                return;
              }
              if (!okRow) { block(`The Retrieval record of "${label}": ${kind} row ${i + 1} for source "${s.id}" says "${row.result || '—'}", but the call completed.`); return; }
              const allowed = kind === 'context' ? [call.count, call.meta.documentedCount] : [call.count];
              if (row.items !== null && call.count !== null && !allowed.includes(row.items)) block(`The Retrieval record of "${label}": ${kind} row ${i + 1} for source "${s.id}" returned ${row.items} item(s), but the call returned ${call.count}.`);
              if (kind === 'search' && row.terms && row.terms.length && call.meta.termsSha256 && termsSha256(row.terms) !== call.meta.termsSha256) block(`The Retrieval record of "${label}": search row ${i + 1} for source "${s.id}" names terms that differ from the call this run made.`);
            });
          }
        }
      }
      out.summary.push(entry);
    }
  }

  // Rule 15's hard ceilings, per module across sources (every call of a usable source, counted or not).
  for (const t of scopes.length ? scopes : [{ scope: null, file: null }]) {
    const mod = t.scope ? t.scope.module : null;
    const forMod = spans.filter((x) => usable.some((u) => u.id === String(x.meta.sourceId)) && (!mod || (x.meta.module ? norm(x.meta.module) === norm(mod) : single)));
    const q = forMod.filter((x) => x.kind !== 'read').length; const r = forMod.filter((x) => x.kind === 'read').length;
    if (q > CEILING.queries) block(`Module "${mod || 'this run'}": ${q} context/search calls exceed Rule 15's hard ceiling of ${CEILING.queries}.`);
    if (r > CEILING.reads) block(`Module "${mod || 'this run'}": ${r} reads exceed Rule 15's hard ceiling of ${CEILING.reads}.`);
  }
  return out;
}

/** The recorded sources that left the run with a usable snapshot (the sources retrieval is required for). */
const usableSources = (doc) => Object.values(doc.sources).filter((e) => runPins.USABLE.includes(e.status) && e.versionId).map((e) => ({ id: e.id, status: e.status, commit: e.commit || null }));

module.exports = { evaluate, usableSources, collectSpans, parseQueries, termsOfCommand, termsSha256, scopeOfFile, TOLERATED_FAILURES, MAX_LINES, CEILING };
