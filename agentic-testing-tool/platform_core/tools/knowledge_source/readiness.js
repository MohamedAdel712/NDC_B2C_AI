'use strict';

// The Stage 1 knowledge readiness check, made when the Project Context is submitted for approval.
//
// A sync record existing proves nothing by itself. This check is made LIVE, against the registry, the approvals, the pinned
// version on disk and the Project Context the reviewer is about to read:
//
//   passes     current · updated · initialized (the snapshot is intact and approved now)
//   passes, with a warning the reviewer sees and the stage keeps
//              stale-fallback  — potentially outdated
//              unavailable / skipped-not-approved / skipped-approval-stale — no knowledge from that source (the existing
//              policy: a missing, unapproved, stale or unreachable source never blocks Stage 1; it is never hidden)
//   blocks     an approved source with no decision in the run's record (approved after the run started)
//              a usable snapshot that is missing, damaged, built from another definition, or no longer approved
//              a Project Context whose "Sync status" rows are absent or disagree with the record (status or commit)
//   legacy     a stage started before this existed, with no record: passes with a notice, never retroactively blocked
//
//   retrieval  for a Stage 1 that started with retrieval enforcement: each (module, usable source) needs a completed, pinned
//              `context` query, and the Retrieval record's Queries table must match the calls the platform recorded
//              (retrievalEvidence.js). Zero results is a successful retrieval. An unavailable source requires nothing.
//
// It reads and checks only. It never synchronizes and never writes.

const fs = require('fs');
const path = require('path');
const registry = require('./registry');
const runPins = require('./runPin');
const { rootsFor } = require('./autoSync');
const retrievalEvidence = require('./retrievalEvidence');

const STATUS_PHRASE = Object.freeze({
  'stale-fallback': 'is potentially outdated (synchronization failed; the last valid snapshot is used)',
  unavailable: 'is unavailable (synchronization failed and no valid snapshot exists)',
  'skipped-not-approved': 'is registered but not approved (never synchronized)',
  'skipped-approval-stale': 'has a definition that changed after approval (never synchronized)',
  'unsupported-type': 'has a source type this version does not support',
});

const cleanCell = (c) => String(c || '').replace(/[`*_]/g, '').trim();
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map(cleanCell);

/** The "Sync status" table of a Project Context: Map id -> {status, commit}. null when there is no such section. */
function parseSyncStatus(text) {
  const lines = String(text).split(/\r?\n/);
  const at = lines.findIndex((l) => /^#{2,6}\s*Sync status\s*$/i.test(l.trim()));
  if (at < 0) return null;
  const rows = new Map();
  for (let i = at + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (/^#{1,6}\s/.test(l)) break;
    if (!/^\s*\|/.test(l) || /^\s*\|?\s*:?-{2,}/.test(l)) continue;
    const [id, status, commit] = cells(l);
    if (!id || /^source$/i.test(id) || /^\{\{/.test(id)) continue;
    const m = /[0-9a-f]{7,64}/i.exec(commit || '');
    rows.set(id, { status: String(status || '').toLowerCase(), commit: m ? m[0].toLowerCase() : null });
  }
  return rows;
}

/**
 * @param {{dataRoot: string, run: string, stageRecord?: object, artifactFiles?: string[], env?: object}} o
 * @returns {{decision: 'pass'|'block'|'legacy', blockers: string[], warnings: string[], notices: string[], sources: object[]}}
 */
function evaluate({ dataRoot, run, stageRecord = null, artifactFiles = [], env, events } = {}) {
  const out = { decision: 'pass', blockers: [], warnings: [], notices: [], sources: [] };
  const block = (m) => out.blockers.push(m);
  let described;
  try { described = registry.readRegistry(dataRoot).sources.map((e) => { try { return registry.describe(e); } catch { return { id: e.id, status: 'invalid-definition' }; } }); } catch (err) {
    out.decision = 'block'; out.blockers.push(`The source registry cannot be read (${err.code || 'ERROR'}), so the run's knowledge sources cannot be checked.`); return out;
  }
  if (!described.length) { out.notices.push('No knowledge sources are registered for this project.'); return out; }

  let doc;
  try { doc = runPins.readPinDoc(dataRoot, run); } catch (err) { out.decision = 'block'; out.blockers.push(`${err.code}: ${err.message}`); return out; }
  const marker = Boolean(stageRecord && stageRecord.knowledgeSync);
  if (!doc) {
    if (marker) { out.decision = 'block'; out.blockers.push('Knowledge synchronization was recorded as started for this stage, but the run has no sync record. Reopen Stage 1 with --refresh-knowledge.'); return out; }
    out.decision = 'legacy';
    out.notices.push('This stage started before automatic knowledge synchronization existed. No run-scoped snapshot is recorded for it, and nothing about it is changed or re-checked.');
    return out;
  }

  const roots = rootsFor(dataRoot);
  // eslint-disable-next-line global-require
  const ks = require('./index');
  for (const d of described) {
    const e = doc.sources[d.id];
    if (!e) {
      if (d.status === 'approved') block(`Source "${d.id}" is approved but the run's sync record has no decision for it (it was approved after the run started). Reopen Stage 1 with --refresh-knowledge to include it.`);
      else out.warnings.push(`Source "${d.id}" is registered but not approved; it is not part of this run's evidence.`);
      continue;
    }
    out.sources.push({ id: d.id, status: e.status, commit: e.commit || null });
    if (STATUS_PHRASE[e.status]) out.warnings.push(`Source "${d.id}" ${STATUS_PHRASE[e.status]}.`);
    if (e.refreshError) out.warnings.push(`Source "${d.id}": the last refresh failed (${e.refreshError.status}); the snapshot this run pinned is kept and may be out of date.`);
    if (e.status === 'unavailable' || e.status.startsWith('skipped') || e.status === 'unsupported-type') {
      if (d.status === 'approved' && e.status.startsWith('skipped')) block(`Source "${d.id}" was approved after the run recorded it as ${e.status}. Reopen Stage 1 with --refresh-knowledge to include it.`);
      continue;
    }
    if (!runPins.USABLE.includes(e.status)) { block(`Source "${d.id}" has an unknown recorded status "${e.status}".`); continue; }
    if (d.status !== 'approved') { block(`Source "${d.id}" is no longer approved (${d.status}); the snapshot this run selected may not be relied on.`); continue; }
    try {
      const cs = ks.cacheStatus(roots, d.id, { env, run });
      if (cs.fingerprint !== e.definitionSha256) block(`Source "${d.id}": its approved definition changed after this run selected its snapshot.`);
      else if (!cs.intact) block(`Source "${d.id}": the snapshot this run selected is damaged or incomplete.`);
      else if (cs.manifest.commit !== e.commit) block(`Source "${d.id}": the snapshot on disk (${String(cs.manifest.commit).slice(0, 12)}) is not the one the run recorded (${String(e.commit).slice(0, 12)}).`);
    } catch (err) { block(`Source "${d.id}": ${err.code || 'ERROR'} — ${String(err.message).split('\n')[0]}`); }
  }

  // The Project Context must say the same thing the record says.
  const contexts = [];
  for (const file of artifactFiles.filter((f) => /(^|[\\/])ProjectContext\.md$/i.test(f))) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    contexts.push({ file, text });
    const rows = parseSyncStatus(text);
    const label = path.basename(path.dirname(path.dirname(file))) || file;
    if (!rows) { block(`The Project Context of "${label}" has no "Sync status" table in its Retrieval record. It must state the sync status of every source the run recorded.`); continue; }
    for (const s of out.sources) {
      const row = rows.get(s.id);
      if (!row) { block(`The Project Context of "${label}" has no Sync status row for source "${s.id}".`); continue; }
      if (row.status !== s.status) block(`The Project Context of "${label}" says source "${s.id}" is "${row.status}", but the run recorded "${s.status}".`);
      else if (runPins.USABLE.includes(s.status) && (!row.commit || !String(s.commit).toLowerCase().startsWith(row.commit))) block(`The Project Context of "${label}" cites commit "${row.commit || '—'}" for source "${s.id}", but the run pinned ${String(s.commit).slice(0, 12)}.`);
    }
  }

  // Retrieval evidence (SKILL.md §7 Rule 15): synchronization alone is not retrieval. Required only for a Stage 1 that started
  // with retrieval enforcement (`knowledgeSync.retrieval`); an earlier stage is never retroactively held to it.
  out.retrieval = { required: false, summary: [] };
  if (stageRecord && stageRecord.knowledgeSync && stageRecord.knowledgeSync.retrieval === 1) {
    const usable = out.sources.filter((s) => runPins.USABLE.includes(s.status) && described.some((d) => d.id === s.id && d.status === 'approved'));
    out.retrieval.required = usable.length > 0;
    const r = retrievalEvidence.evaluate({ dataRoot, run, doc, usable, contexts, events });
    out.blockers.push(...r.blockers);
    out.warnings.push(...r.warnings);
    out.retrieval.summary = r.summary;
  }
  if (out.blockers.length) out.decision = 'block';
  return out;
}

module.exports = { evaluate, parseSyncStatus };
