// .version-state.json (ARCHITECTURE.md §6.1, §13.2): the history of version operations and the previous
// version. It is NOT the source of "active version" — the live markers are (markers.js). Written atomically
// (run_manager/atomicFile writeJsonAtomic); an unreadable file is reported, never silently replaced.

'use strict';

const fs = require('fs');
const path = require('path');

const { writeJsonAtomic } = require('../run_manager/atomicFile');

const FILE = '.version-state.json';
const FORMAT = 1;

/** @returns {{format: number, previous: string|null, history: object[], problems: string[]}} */
function read(toolRoot) {
  const p = path.join(toolRoot, FILE);
  let raw;
  try { raw = fs.readFileSync(p, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return { format: FORMAT, previous: null, history: [], problems: [] };
    return { format: FORMAT, previous: null, history: [], problems: [`${FILE}: ${err.code}`] };
  }
  let s;
  try { s = JSON.parse(raw); } catch (err) { return { format: FORMAT, previous: null, history: [], problems: [`${FILE} is not JSON (${err.message})`] }; }
  if (!s || s.stateFormat !== FORMAT || !Array.isArray(s.history)) {
    return { format: FORMAT, previous: null, history: [], problems: [`${FILE} has stateFormat ${JSON.stringify(s && s.stateFormat)}; this manager reads ${FORMAT}`] };
  }
  return { format: FORMAT, previous: s.previous || null, history: s.history, problems: [] };
}

/** Appends one history entry; `previous` becomes the entry's `from` when the version changed. */
function append(toolRoot, entry) {
  const cur = read(toolRoot);
  if (cur.problems.length) throw new Error(`Cannot record the operation: ${cur.problems.join('; ')}`);
  const next = {
    stateFormat: FORMAT,
    previous: entry.from && entry.from !== entry.to ? entry.from : cur.previous,
    history: [...cur.history, entry],
  };
  writeJsonAtomic(path.join(toolRoot, FILE), next);
  return next;
}

module.exports = { FILE, FORMAT, read, append };
