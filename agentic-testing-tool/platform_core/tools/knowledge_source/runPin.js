'use strict';

// The run's knowledge sync record — `<run>/metadata/knowledge_sync.json`.
//
// It records, per source, which snapshot this run selected when its Project Context started: the status, the commit, the
// approved definition fingerprint and the version folder. It is the run's PIN: every read that names the run uses exactly
// that version. It also keeps every earlier pin (`history`) and an event log, so a refresh never overwrites evidence and the
// retention logic can see everything the run ever depended on.
//
// The record is written only by this tool's lifecycle code (autoSync.js), atomically. It never holds document text.

const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('../run_manager/atomicFile');
const { KnowledgeSourceError } = require('./errors');

const FILE = 'knowledge_sync.json';
const SCHEMA = 'knowledge-sync/1';
const RUN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,200}$/;
/** Statuses that leave the run with a snapshot it can read. */
const USABLE = Object.freeze(['current', 'updated', 'initialized', 'stale-fallback']);

function runDir(dataRoot, run) {
  if (typeof run !== 'string' || !RUN_NAME_RE.test(run)) throw new KnowledgeSourceError('--run must be the name of an existing run folder.', 'INVALID_ARGUMENT');
  const dir = path.join(dataRoot, 'runs', run);
  let st = null;
  try { st = fs.lstatSync(dir); } catch { /* handled below */ }
  if (!st || !st.isDirectory() || st.isSymbolicLink()) throw new KnowledgeSourceError('--run does not name an existing run folder of this project.', 'INVALID_ARGUMENT');
  return dir;
}

const pinFile = (dataRoot, run) => path.join(runDir(dataRoot, run), 'metadata', FILE);

/** The record, null when the run has none, or RUN_SYNC_INVALID when it exists but cannot be trusted. */
function readPinDoc(dataRoot, run) {
  const file = pinFile(dataRoot, run);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw new KnowledgeSourceError('The run\'s knowledge sync record could not be read.', 'RUN_SYNC_INVALID');
  }
  let doc;
  try { doc = JSON.parse(text.replace(/^﻿/, '')); } catch { throw new KnowledgeSourceError('The run\'s knowledge sync record is not valid JSON. It is written only by the platform; it is never repaired by hand.', 'RUN_SYNC_INVALID'); }
  if (!doc || typeof doc !== 'object' || doc.schema !== SCHEMA || !doc.sources || typeof doc.sources !== 'object' || Array.isArray(doc.sources)) throw new KnowledgeSourceError('The run\'s knowledge sync record has an unknown shape.', 'RUN_SYNC_INVALID');
  return doc;
}

function writePinDoc(dataRoot, run, doc) { writeJsonAtomic(pinFile(dataRoot, run), doc); }

/**
 * The pin a read must use for one source: {versionId, commit}. A run with no record, or no entry for the source, or an entry
 * that recorded no snapshot, cannot read — it is never given "whatever is current".
 */
function requirePin(dataRoot, run, sourceId) {
  const doc = readPinDoc(dataRoot, run);
  if (!doc) throw new KnowledgeSourceError(`Run "${run}" has no knowledge sync record, so it has no snapshot of "${sourceId}" to read. Starting its Project Context (state start 1) records one.`, 'RUN_SYNC_MISSING');
  const entry = doc.sources[sourceId];
  if (!entry) throw new KnowledgeSourceError(`Run "${run}"'s knowledge sync record does not include "${sourceId}" (it was registered or approved after the run started). Reopen Stage 1 with --refresh-knowledge to include it.`, 'RUN_SYNC_MISSING');
  if (!USABLE.includes(entry.status) || !entry.versionId) throw new KnowledgeSourceError(`Run "${run}" recorded "${sourceId}" as ${entry.status}: it has no snapshot for this run, and nothing newer is used silently.`, 'SNAPSHOT_PIN_UNAVAILABLE');
  return { versionId: entry.versionId, commit: entry.commit, definitionSha256: entry.definitionSha256 };
}

/**
 * How a read that names a run is treated.
 *   pinned   the run has a sync record: reads use it
 *   new      no record, and the run has not started Stage 1: the lifecycle records one first
 *   legacy   no record, and Stage 1 already started (or the run predates the run state model): reads stay as they always
 *            were — unpinned, current version — and nothing is migrated
 */
function runMode(dataRoot, run) {
  if (readPinDoc(dataRoot, run)) return 'pinned';
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(path.join(runDir(dataRoot, run), 'metadata', 'run.json'), 'utf8')); } catch { return 'legacy'; }
  if (!meta || meta.stateSchemaVersion === undefined || meta.stateSchemaVersion === null) return 'legacy';
  const stage1 = meta.stages && meta.stages['1'];
  return !stage1 || stage1.status === 'Not Started' ? 'new' : 'legacy';
}

module.exports = { FILE, SCHEMA, USABLE, runDir, pinFile, readPinDoc, writePinDoc, requirePin, runMode };
