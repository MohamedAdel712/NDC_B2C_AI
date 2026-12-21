// Read-only views for `version`, `list` and `doctor` (ARCHITECTURE.md §6.3, §9.2): the active version from the
// live markers, the pin, the store, the history, and drift — live files that no longer match the active
// release's payload manifest. Nothing here writes.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const store = require('./store');
const markers = require('./markers');
const state = require('./state');
const manager = require('./manager');

const LIVE = ['platform_core/', 'workflows_and_pipelines/'];
// Files the installer adds to or carries into the live trees, so they are not drift.
const ADDED = new Set(['platform_core/.platform-version.json', 'workflows_and_pipelines/.platform-version.json', 'platform_core/knowledge/.shipped-knowledge.json']);

/**
 * Live files that differ from (or are missing against) the active stored release.
 * @returns {{checked: boolean, changed: string[], missing: string[], why?: string}}
 */
function drift(toolRoot, version) {
  const v = store.verify(toolRoot, version);
  if (!v.manifest) return { checked: false, changed: [], missing: [], why: `${version} is not in the store` };
  const changed = [];
  const missing = [];
  for (const f of v.manifest.files) {
    if (!LIVE.some((p) => f.path.startsWith(p)) || ADDED.has(f.path)) continue;
    let buf;
    try { buf = fs.readFileSync(path.join(toolRoot, ...f.path.split('/'))); } catch { missing.push(f.path); continue; }
    if (crypto.createHash('sha256').update(buf).digest('hex') !== f.sha256) changed.push(f.path);
  }
  return { checked: true, changed, missing };
}

/** Everything `version` and `doctor` report about versions. */
function summary(toolRoot) {
  const act = markers.active(toolRoot);
  const pin = manager.readPin(toolRoot);
  const st = state.read(toolRoot);
  let channel = null;
  let stored = false;
  if (act.version) {
    try { channel = JSON.parse(fs.readFileSync(path.join(store.storeDir(toolRoot), act.version, 'release.json'), 'utf8')).channel; stored = true; } catch { /* not from a release */ }
  }
  return {
    active: act.version,
    markers: act.state,
    markerProblems: act.problems,
    payloadSha256: act.payloadSha256,
    channel,
    fromRelease: stored,
    pin: pin.state === 'ok' ? pin.pin.version : null,
    pinState: pin.state,
    pinProblem: pin.problem || null,
    previous: st.previous,
    history: st.history.length,
    stateProblems: st.problems,
    drift: act.version && stored ? drift(toolRoot, act.version) : null,
  };
}

/** Stored versions with their roles; `verify` re-hashes each (slower). */
function rows(toolRoot, { verify = true } = {}) {
  const s = summary(toolRoot);
  return store.list(toolRoot).map((x) => ({
    version: x.version,
    channel: x.channel,
    active: x.version === s.active,
    previous: x.version === s.previous,
    pinned: x.version === s.pin,
    verified: verify ? store.verify(toolRoot, x.version).ok : null,
  }));
}

/**
 * What `update [<v>]` does. A named version is installed whatever its direction; without one, `update`
 * only ever moves forward, so an active version newer than the newest release (a pre-release, or one
 * installed with --from) is never replaced by an older one.
 * @returns {{install: boolean, message?: string}}
 */
function updateDecision({ active, version, named, pre = false }) {
  if (version === active) return { install: false, message: `${version} is already active. Nothing to do.` };
  const semver = require('./semver');
  if (!named && active && semver.valid(active) && semver.compare(version, active) < 0) {
    return { install: false, message: `The active ${active} is newer than the newest ${pre ? '' : 'stable '}release ${version}. Nothing to do. To go back, use \`rollback --to <v>\` or \`update <v>\`.` };
  }
  return { install: true };
}

module.exports = { drift, summary, rows, updateDecision };
