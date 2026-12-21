'use strict';

// Conservative retention of old cache versions.
//
// A version is removed ONLY when the tool can establish that nothing depends on it. When it cannot establish that, it keeps
// the version. A version is kept when ANY of these holds:
//
//   - it is the current version, or one of the newest KEEP_NEWEST versions;
//   - any run of this project pins it, or ever pinned it (`knowledge_sync.json`, current pin or history), whatever that run's
//     status — a Completed, Failed or Cancelled run still needs its evidence to be reproducible;
//   - any Markdown file under the project's data root cites its commit (`<source>:<path>:<start>-<end>@<commit>`). A cited
//     commit is a prefix, so a prefix that matches several versions protects ALL of them;
//   - it cannot be read well enough to be judged;
//   - anything in the search itself was unreadable, unparsable or too large to finish: then NOTHING is removed.
//
// The legacy cache (a cache written before versions existed) is never a candidate. Text-free snapshots (compare baselines)
// have their own retention and are untouched here.

const fs = require('fs');
const path = require('path');
const cache = require('./cache');
const versions = require('./versions');

const KEEP_NEWEST = 3;
const MAX_FILES_SCANNED = 50000;
const SKIP_DIRS = new Set(['.git', 'node_modules']);

/** Every version id and commit prefix the project still depends on for one source. `ambiguous` = could not be sure. */
function collectReferences({ dataRoot, sourceId }) {
  const out = { versionIds: new Set(), commitPrefixes: new Set(), ambiguous: false, reason: null };
  const unsure = (why) => { out.ambiguous = true; if (!out.reason) out.reason = why; };

  // 1. Run pins: the current pin and every superseded one, in every run folder.
  const runsDir = path.join(dataRoot, 'runs');
  let runs = [];
  try { runs = fs.readdirSync(runsDir, { withFileTypes: true }); } catch (err) { if (!err || err.code !== 'ENOENT') unsure('the runs folder could not be listed'); }
  for (const e of runs) {
    if (!e.isDirectory()) continue;
    const file = path.join(runsDir, e.name, 'metadata', 'knowledge_sync.json');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if (!err || err.code !== 'ENOENT') unsure(`a run's sync record could not be read (${e.name})`); continue; }
    let doc;
    try { doc = JSON.parse(text.replace(/^﻿/, '')); } catch { unsure(`a run's sync record is not valid JSON (${e.name})`); continue; }
    if (!doc || typeof doc.sources !== 'object' || doc.sources === null || Array.isArray(doc.sources)) { unsure(`a run's sync record has an unknown shape (${e.name})`); continue; }
    const entry = doc.sources[sourceId];
    if (!entry) continue;
    for (const p of [entry, ...(Array.isArray(entry.history) ? entry.history : [])]) {
      if (p && typeof p.versionId === 'string') out.versionIds.add(p.versionId);
      if (p && typeof p.commit === 'string' && p.commit) out.commitPrefixes.add(p.commit.toLowerCase());
    }
  }

  // 2. Citations in any artifact: `<source>:<path>:<start>-<end>@<commit>`.
  const re = new RegExp(`\\b${sourceId}:[^\\s|\`'"]+:\\d+-\\d+@([0-9a-f]{7,40})\\b`, 'gi');
  let scanned = 0;
  const stack = [dataRoot];
  while (stack.length && !out.ambiguous) {
    const d = stack.pop();
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { unsure('a folder could not be listed'); break; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) stack.push(p); continue; }
      if (!/\.md$/i.test(e.name)) continue;
      scanned += 1;
      if (scanned > MAX_FILES_SCANNED) { unsure('too many files to scan'); break; }
      let text;
      try { text = fs.readFileSync(p, 'utf8'); } catch { unsure('a Markdown file could not be read'); break; }
      for (const m of text.matchAll(re)) out.commitPrefixes.add(m[1].toLowerCase());
    }
  }
  return out;
}

const readManifest = (versionDir) => { try { return JSON.parse(fs.readFileSync(path.join(versionDir, 'manifest.json'), 'utf8')); } catch { return null; } };

/**
 * Removes the versions that provably nothing depends on. Returns what was removed and, for every kept version, why.
 * Never throws for a retention problem: a problem means "keep everything" and says so.
 */
function prune({ base, sourceDir, dataRoot, sourceId, keepNewest = KEEP_NEWEST }) {
  const ids = versions.listVersions(sourceDir);
  const result = { removed: [], retained: [], note: null };
  if (!ids.length) return result;
  try {
    const refs = collectReferences({ dataRoot, sourceId });
    const cur = versions.readCurrent(sourceDir);
    const info = ids.map((id) => ({ id, manifest: readManifest(path.join(versions.versionsDir(sourceDir), id)) }));
    const newest = new Set(info.filter((x) => x.manifest && x.manifest.syncedAt).sort((a, b) => (a.manifest.syncedAt < b.manifest.syncedAt ? 1 : -1)).slice(0, keepNewest).map((x) => x.id));
    for (const { id, manifest } of info) {
      const commit = versions.commitOfVersionId(id);
      let why = null;
      if (refs.ambiguous) why = `kept: could not establish that nothing depends on it (${refs.reason})`;
      else if (cur && cur.versionId === id) why = 'current version';
      else if (!manifest || !manifest.syncedAt) why = 'kept: unreadable, so it cannot be judged';
      else if (newest.has(id)) why = `one of the newest ${keepNewest}`;
      else if (refs.versionIds.has(id)) why = 'pinned by a run';
      else if ([...refs.commitPrefixes].some((p) => commit.startsWith(p) || p.startsWith(commit))) why = 'its commit is pinned or cited (matched by prefix)';
      if (why) { result.retained.push({ versionId: id, reason: why }); continue; }
      cache.removeTree(base, path.join(versions.versionsDir(sourceDir), id));
      result.removed.push(id);
    }
    if (refs.ambiguous) result.note = `Nothing was removed: ${refs.reason}.`;
  } catch (err) {
    result.removed = result.removed || [];
    result.note = `Nothing further was removed: retention stopped on an unexpected problem (${err && err.code ? err.code : 'ERROR'}).`;
  }
  return result;
}

module.exports = { KEEP_NEWEST, collectReferences, prune };
