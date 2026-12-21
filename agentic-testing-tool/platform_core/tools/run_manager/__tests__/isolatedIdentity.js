// Test helper (not a test file). Gives a fixture a TEMPORARY Automation Root that is judged against a TEMPORARY
// identity state, never the live project's `platform_core_data/automation_root.json`.
//
// Why this exists: the Automation Root gate (`requireAutomationRoot`) compares the configured root with the identity
// recorded in the data root of the Tool Root it resolves. A fixture that only sets AGENTIC_TESTING_AUTOMATION_ROOT
// keeps resolving the REAL Tool Root, so once the live project records an identity, every temporary root looks like
// an unconfirmed relocation of it and the gate (correctly) refuses. The fix belongs in the fixtures: they must run
// against their own Tool Root. Production identity validation is untouched.
//
// What it sets (all restored by `restore()`):
//   AGENTIC_TESTING_TOOL_ROOT        <base>/_tool   - a marker-only Tool Root with its own empty platform_core_data/
//   AGENTIC_TESTING_AUTOMATION_ROOT  the temporary Automation Root (outside the temporary Tool Root)
//   AGENTIC_TESTING_DATA_ROOT        cleared for the duration, so an inherited value cannot point back at the live data
// Child processes inherit these through process.env.

'use strict';

const fs = require('fs');
const path = require('path');

const KEYS = ['AGENTIC_TESTING_TOOL_ROOT', 'AGENTIC_TESTING_AUTOMATION_ROOT', 'AGENTIC_TESTING_DATA_ROOT', 'AGENTIC_TESTING_CONFIG', 'AGENTIC_TESTING_AUTOMATION_ROOT_ID'];
const LIVE_TOOL_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const norm = (p) => path.resolve(p).split(path.sep).join('/').toLowerCase();

/** True when `child` is `parent` or inside it. */
const within = (parent, child) => {
  const rel = path.relative(norm(parent), norm(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** Creates <base>/_tool: a marker-only Tool Root with its own config and an empty data root (no identity record). */
function prepareIsolatedTool({ base }) {
  if (within(LIVE_TOOL_ROOT, base)) throw new Error(`isolateAutomationIdentity: ${base} is inside the live Tool Root; fixtures must use a disposable directory outside it.`);
  const toolRoot = path.join(base, '_tool');
  const dataRoot = path.join(toolRoot, 'platform_core_data');
  fs.mkdirSync(path.join(toolRoot, 'platform_core', 'tools', 'platform_paths'), { recursive: true });
  fs.writeFileSync(path.join(toolRoot, 'platform_core', 'tools', 'platform_paths', 'paths.js'), '// Tool Root marker (test fixture)\n');
  fs.mkdirSync(dataRoot, { recursive: true });
  // A minimal installed-layout config: the disposable `base` is the Target Project. No automation.projectRoot -
  // the temporary root comes from the environment override, which gets the same validation and identity check.
  fs.writeFileSync(path.join(toolRoot, 'platform.config.json'), `${JSON.stringify({
    configVersion: 1,
    mode: 'installed',
    targetRoot: '..',
    dataRoot: 'platform_core_data',
    target: { testDirs: {}, automationRoot: null, writeAllowlist: [], readDenylist: [], detectedStack: null },
    git: { mode: 'off', commitBaseline: false },
  }, null, 2)}\n`);

  return { toolRoot, dataRoot };
}

/**
 * Establishes the temporary root's identity in the temporary data root — exactly what `init` / `automation-root
 * establish` does for a real project (generation and repair refuse an unestablished root). Never the live data root.
 */
function establishTemporaryIdentity({ toolRoot, dataRoot, automationRoot }) {
  if (within(LIVE_TOOL_ROOT, dataRoot)) throw new Error('refusing to establish an identity in the live data root');
  // eslint-disable-next-line global-require
  const shared = require('../../platform_paths/automationSharedIdentity');
  // eslint-disable-next-line global-require
  const evidence = require('../../platform_paths/automationEvidence');
  if (fs.existsSync(shared.sharedPath(dataRoot))) return;
  fs.mkdirSync(automationRoot, { recursive: true });
  const now = new Date('2026-11-15T00:00:00.000Z');
  shared.establish({ dataRoot, rootPath: automationRoot, configuredAs: null, evidence: evidence.collectEvidence(automationRoot, { toolRoot, now }), now, by: 'test fixture' });
}

/**
 * Environment for CHILD processes only (process.env is not touched): `{ ...baseEnv }` with the isolated Tool Root and
 * Automation Root set and any inherited data-root/config override removed.
 */
function isolatedEnv({ base, automationRoot, baseEnv = process.env, establish = true }) {
  const { toolRoot, dataRoot } = prepareIsolatedTool({ base });
  if (establish) establishTemporaryIdentity({ toolRoot, dataRoot, automationRoot });
  const env = { ...baseEnv, AGENTIC_TESTING_TOOL_ROOT: toolRoot, AGENTIC_TESTING_AUTOMATION_ROOT: automationRoot };
  delete env.AGENTIC_TESTING_DATA_ROOT;
  delete env.AGENTIC_TESTING_CONFIG;
  delete env.AGENTIC_TESTING_AUTOMATION_ROOT_ID;
  return env;
}

/**
 * Applies the isolation to THIS process (and, through inheritance, its children).
 * @param {Object} o
 * @param {string} o.base            a disposable directory the caller owns (never inside the live Tool Root)
 * @param {string} o.automationRoot  the temporary Automation Root (must not be inside the temporary Tool Root)
 * @param {boolean} [o.establish]    establish its identity in the temporary data root (default true, like init)
 * @returns {{toolRoot: string, dataRoot: string, restore: () => void}}
 */
function isolateAutomationIdentity({ base, automationRoot, establish = true }) {
  const { toolRoot, dataRoot } = prepareIsolatedTool({ base });
  if (establish) establishTemporaryIdentity({ toolRoot, dataRoot, automationRoot });
  const prior = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  process.env.AGENTIC_TESTING_TOOL_ROOT = toolRoot;
  process.env.AGENTIC_TESTING_AUTOMATION_ROOT = automationRoot;
  delete process.env.AGENTIC_TESTING_DATA_ROOT;
  delete process.env.AGENTIC_TESTING_CONFIG;
  delete process.env.AGENTIC_TESTING_AUTOMATION_ROOT_ID;

  return {
    toolRoot,
    dataRoot,
    restore() {
      for (const k of KEYS) { if (prior[k] === undefined) delete process.env[k]; else process.env[k] = prior[k]; }
    },
  };
}

module.exports = { isolateAutomationIdentity, isolatedEnv, LIVE_TOOL_ROOT, within };
