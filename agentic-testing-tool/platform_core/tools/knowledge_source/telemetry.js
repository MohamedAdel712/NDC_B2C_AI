'use strict';

// Retrieval-cost telemetry, through the platform's own observability mechanism.
//
// A read-only command can record one TOOL_STARTED / TOOL_COMPLETED (or TOOL_FAILED) pair into a run's
// ObservabilityEvents.jsonl. It does so ONLY when the caller names a run (`--run <folder>`): without it nothing is
// written anywhere, so every existing use of search, context and read is unchanged.
//
//   knowledge_source.search / .context   one retrieval query
//   knowledge_source.read                one evidence expansion
//
// The events carry counts, the source id, the command's options and — for a read — the cited path and line range.
// They also carry what the Stage 1 approval check needs to verify the run's retrieval (retrievalEvidence.js): the module,
// whether the call used the run's pinned snapshot (`snapshotMode`) and which version (`versionId`), and `termsSha256` — a hash
// of the normalized search terms, so a Retrieval record row can be matched to a call without the terms being stored.
// They never carry document text, an excerpt, or the search terms. A telemetry failure is surfaced on stderr and
// never changes the command's result or exit code (observability rule: the QA operation continues).

const fs = require('fs');
const path = require('path');
const { startSpan, endSpan } = require('../observability/recorder');
const { KnowledgeSourceError } = require('./errors');

const RUN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,200}$/;

/** The run folder this command may record into: a plain name of an existing run under the project's data root. */
function runFolderOf(dataRoot, value) {
  if (typeof value !== 'string' || !RUN_NAME_RE.test(value)) throw new KnowledgeSourceError('--run must be the name of an existing run folder.', 'INVALID_ARGUMENT');
  const dir = path.join(dataRoot, 'runs', value);
  let st = null;
  try { st = fs.lstatSync(dir); } catch { /* handled below */ }
  if (!st || !st.isDirectory() || st.isSymbolicLink()) throw new KnowledgeSourceError('--run does not name an existing run folder of this project.', 'INVALID_ARGUMENT');
  return value;
}

/**
 * Runs `fn`. When `run` is given, records its cost as one tool span. `describe(result)` returns what is recorded:
 * `{count, metadata}` — counts and references only.
 * @param {{dataRoot: string, run?: string, tool: string, now?: () => Date, warn?: (msg: string) => void}} o
 * @param {() => object} fn
 * @param {(result: object) => {count?: number, metadata?: object}} describe
 */
function track({ dataRoot, run, tool, meta, now = () => new Date(), warn = (m) => console.error(m) }, fn, describe) {
  if (run === undefined) return fn();
  const runFolder = runFolderOf(dataRoot, run);
  let opened = null;
  try { opened = startSpan({ runFolder, dataRoot, type: 'TOOL_STARTED', now: now(), source: 'platform-tool', tool }); } catch (err) { warn(`Observability: ${String(err.message).split('\n')[0]}`); }
  if (opened && opened.warning) warn(opened.warning);
  const close = (type, extra) => {
    if (!opened || !opened.spanId) return;
    try {
      const r = endSpan({ runFolder, dataRoot, type, spanId: opened.spanId, now: now(), source: 'platform-tool', tool, ...extra });
      if (r.warning) warn(r.warning);
    } catch (err) { warn(`Observability: ${String(err.message).split('\n')[0]}`); }
  };
  let result;
  try { result = fn(); } catch (err) {
    // `meta` is what the caller knew BEFORE the call (source, module, evidence mode, terms hash): a failed span keeps it, so the
    // approval check can tell which source and module a failed query was aimed at.
    close('TOOL_FAILED', { errorType: typeof err.code === 'string' ? err.code : 'ERROR', ...(meta ? { metadata: { ...meta, snapshotMode: 'unknown' } } : {}) });
    throw err;
  }
  const d = describe ? describe(result) : {};
  const metadata = meta || d.metadata ? { ...(meta || {}), ...(d.metadata || {}) } : null;
  close('TOOL_COMPLETED', { ...(Number.isInteger(d.count) ? { count: d.count } : {}), ...(metadata ? { metadata } : {}) });
  return result;
}

module.exports = { track, runFolderOf };
