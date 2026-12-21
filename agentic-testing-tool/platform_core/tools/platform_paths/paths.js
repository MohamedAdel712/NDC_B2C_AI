// Platform Paths — the single place the platform's two roots are resolved.
//
// The platform is installed INTO the repository it tests (pipeline.md §13), so two distinct roots
// exist and must never be confused:
//
//   Tool Root    the agentic-testing-tool/ folder — platform_core/, platform_core_data/,
//                workflows_and_pipelines/, platform.config.json. Read + write, unrestricted.
//   Target Root  the host application's repository. Readable for technical facts only; writable
//                only inside the configured automation directory (pipeline.md §6 Rule 9).
//
// Zero project-specific data lives here, and this module deliberately depends on no other tool
// module — every one of them depends on it, so it sits at the bottom of the graph. Every path is
// resolved from configuration or an explicit argument, never from process.cwd().
//
// See README.md in this folder for the configuration contract.

const fs = require('fs');
const path = require('path');
const identity = require('./automationIdentity');
const sharedIdentity = require('./automationSharedIdentity');
const automationEvidence = require('./automationEvidence');
const projectConfig = require('./projectConfig');

/** Files/dirs whose presence identifies a directory as the Tool Root. */
const MARKERS = [
  'platform.config.json',
  path.join('platform_core', 'tools', 'platform_paths', 'paths.js'),
];

const CONFIG_FILENAME = 'platform.config.json';
const LOCAL_CONFIG_FILENAME = 'platform.config.local.json';
const SUPPORTED_CONFIG_VERSION = 1;
const DEFAULT_DATA_DIRNAME = 'platform_core_data';
// NO DEFAULT Automation Root. An installation without `automation.projectRoot` is valid: every stage that does
// not touch automation code works, and automation operations refuse with AUTOMATION_ROOT_NOT_CONFIGURED.
const GIT_MODES = ['tool-repo', 'host-repo', 'off'];
const MODES = ['installed', 'self-hosted'];

/**
 * Secret-bearing patterns the platform must never read out of the Target Project. Merged with —
 * never replaced by — `target.readDenylist` from config (pipeline.md §13.2). Credentials reach the
 * platform only via platform_core_data/knowledge_base/credentials/credentials.json.
 */
const BUILTIN_READ_DENYLIST = Object.freeze([
  '.env',
  '.env.*',
  '**/credentials*.json',
  '**/secrets*',
  '**/*.pem',
  '**/*.key',
  '**/.aws/**',
  '**/id_rsa*',
]);

const ENV_KEYS = Object.freeze({
  toolRoot: 'AGENTIC_TESTING_TOOL_ROOT',
  dataRoot: 'AGENTIC_TESTING_DATA_ROOT',
  targetRoot: 'AGENTIC_TESTING_TARGET_ROOT',
  gitMode: 'AGENTIC_TESTING_GIT_MODE',
  config: 'AGENTIC_TESTING_CONFIG',
  mode: 'AGENTIC_TESTING_MODE',
  automationRoot: 'AGENTIC_TESTING_AUTOMATION_ROOT',
  // The EXPECTED shared automationRootId (CI/ephemeral). A value to check against, never proof or authorization.
  automationRootId: 'AGENTIC_TESTING_AUTOMATION_ROOT_ID',
});

class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Absolute, POSIX-separator form. Keeps every comparison and every emitted path consistent. */
function normalize(p) {
  return path.resolve(p).split(path.sep).join('/');
}

/** POSIX-relative path of `abs` within `base`, or null when `abs` escapes `base`. */
function relativeWithin(base, abs) {
  const rel = path.relative(base, abs).split(path.sep).join('/');
  if (rel === '') return '.';
  if (rel.startsWith('../') || rel === '..' || path.isAbsolute(rel)) return null;
  return rel;
}

function isWithin(base, abs) {
  return relativeWithin(base, abs) !== null;
}

// -------------------------------------------------------------------------------------------------
// Tool Root discovery
// -------------------------------------------------------------------------------------------------

function hasMarker(dir, fsImpl) {
  return MARKERS.some((marker) => fsImpl.existsSync(path.join(dir, marker)));
}

/**
 * Walk up from `startDir` to the filesystem root; the first directory containing any MARKER wins.
 * @returns {{ toolRoot: string, searched: string[] }}
 * @throws {ConfigError} when no marker is found, listing every directory searched.
 */
function findToolRoot(startDir, fsImpl) {
  const searched = [];
  let dir = path.resolve(startDir);
  for (;;) {
    searched.push(normalize(dir));
    if (hasMarker(dir, fsImpl)) return { toolRoot: normalize(dir), searched };
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new ConfigError(
    `Could not locate the Tool Root: no directory from "${normalize(startDir)}" up to the ` +
      `filesystem root contains ${MARKERS.map((m) => `"${m.split(path.sep).join('/')}"`).join(' or ')}.\n` +
      `Searched:\n${searched.map((d) => `  ${d}`).join('\n')}\n` +
      'If the platform is installed, run `agentic-testing doctor` from inside the tool folder, ' +
      `or set ${ENV_KEYS.toolRoot}.`,
  );
}

// -------------------------------------------------------------------------------------------------
// Config loading
// -------------------------------------------------------------------------------------------------

function readJson(file, fsImpl) {
  let raw;
  try {
    raw = fsImpl.readFileSync(file, 'utf8');
  } catch (err) {
    throw new ConfigError(`Could not read config file "${normalize(file)}": ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ConfigError(
      `Config file "${normalize(file)}" is not valid JSON: ${err.message}. ` +
        'Fix the syntax — the platform will not guess at your configuration.',
    );
  }
}

function assertConfigVersion(config, file) {
  const version = config.configVersion;
  if (version === undefined) {
    throw new ConfigError(
      `Config file "${normalize(file)}" is missing "configVersion". Add "configVersion": ` +
        `${SUPPORTED_CONFIG_VERSION}.`,
    );
  }
  if (!Number.isInteger(version)) {
    throw new ConfigError(
      `Config file "${normalize(file)}" has a non-integer "configVersion" (${JSON.stringify(version)}).`,
    );
  }
  if (version !== SUPPORTED_CONFIG_VERSION) {
    throw new ConfigError(
      `Config file "${normalize(file)}" declares configVersion ${version}, but this build of the ` +
        `platform supports configVersion ${SUPPORTED_CONFIG_VERSION}. ` +
        (version > SUPPORTED_CONFIG_VERSION
          ? 'Upgrade the platform (run `node bin/agentic-testing.js upgrade --target <your project root>` ' +
            'from a newer clone of the platform repository) to read this config.'
          : 'Run `agentic-testing upgrade` to migrate this config forward.'),
    );
  }
}

/** Shallow merge, one level deep for `target` and `git`, so a local override needn't restate all. */
function mergeConfig(base, override) {
  const out = { ...base, ...override };
  for (const key of ['target', 'git']) {
    if (base[key] || override[key]) {
      out[key] = { ...(base[key] || {}), ...(override[key] || {}) };
    }
  }
  return out;
}

function loadConfig(toolRoot, env, fsImpl, resolution) {
  const explicit = env[ENV_KEYS.config];
  const basePath = explicit ? path.resolve(explicit) : path.join(toolRoot, CONFIG_FILENAME);

  if (explicit && !fsImpl.existsSync(basePath)) {
    throw new ConfigError(
      `${ENV_KEYS.config} points at "${normalize(basePath)}", which does not exist.`,
    );
  }
  if (!fsImpl.existsSync(basePath)) {
    resolution.push(`config: none found at ${normalize(basePath)} — using built-in defaults`);
    return { config: {}, configPath: null, notes: [] };
  }

  const config = readJson(basePath, fsImpl);
  assertConfigVersion(config, basePath);
  resolution.push(`config: loaded ${normalize(basePath)}`);

  const localPath = path.join(path.dirname(basePath), LOCAL_CONFIG_FILENAME);
  if (fsImpl.existsSync(localPath)) {
    const local = readJson(localPath, fsImpl);
    if (local.configVersion !== undefined) assertConfigVersion(local, localPath);
    resolution.push(`config: merged local override ${normalize(localPath)}`);
    // The Automation Root and its identity are never overridden here: a developer's own path goes through the
    // identity-checked machine-local state (`agentic-testing automation-root set-local`). An `automation` block in
    // the local file is IGNORED and reported, never merged.
    const notes = [];
    if (local && Object.prototype.hasOwnProperty.call(local, 'automation')) {
      const { automation, ...rest } = local;
      notes.push(`${LOCAL_CONFIG_FILENAME} sets "automation" (${Object.keys(automation || {}).join(', ') || 'empty'}), which a local override may not change — it is ignored. Use \`agentic-testing automation-root set-local --path <p>\` for a per-developer Automation Root path.`);
      resolution.push(`config: ignored "automation" in ${normalize(localPath)} (use automation-root set-local)`);
      return { config: mergeConfig(config, rest), configPath: normalize(basePath), notes };
    }
    return { config: mergeConfig(config, local), configPath: normalize(basePath), notes };
  }

  return { config, configPath: normalize(basePath), notes: [] };
}

// -------------------------------------------------------------------------------------------------
// Field resolution
// -------------------------------------------------------------------------------------------------

/**
 * Resolve one field across the precedence chain: explicit argument > env > config > default.
 * A declared-but-conflicting env/config pair is a hard error for `mode` only (see resolveMode).
 */
function pick({ argValue, envValue, configValue, defaultValue, name, resolution }) {
  if (argValue !== undefined && argValue !== null) {
    resolution.push(`${name}: from explicit argument`);
    return argValue;
  }
  if (envValue !== undefined && envValue !== null && envValue !== '') {
    resolution.push(`${name}: from env`);
    return envValue;
  }
  if (configValue !== undefined && configValue !== null) {
    resolution.push(`${name}: from config`);
    return configValue;
  }
  resolution.push(`${name}: built-in default`);
  return defaultValue;
}

/**
 * `mode` is the one field where env and config disagreeing is a hard error rather than a
 * precedence question: silently choosing a winner would decide whether the platform may write into
 * somebody else's repository.
 */
function resolveMode(config, env, resolution) {
  const fromConfig = config.mode;
  const fromEnv = env[ENV_KEYS.mode];

  for (const [source, value] of [['config', fromConfig], ['env', fromEnv]]) {
    if (value !== undefined && value !== null && !MODES.includes(value)) {
      throw new ConfigError(
        `Invalid mode "${value}" from ${source}. Expected one of: ${MODES.join(', ')}.`,
      );
    }
  }

  if (fromConfig && fromEnv && fromConfig !== fromEnv) {
    throw new ConfigError(
      `Conflicting mode: config says "${fromConfig}" but ${ENV_KEYS.mode} says "${fromEnv}". ` +
        'Refusing to guess which is correct — unset the environment variable, or fix the config.',
    );
  }

  if (fromEnv) {
    resolution.push('mode: from env');
    return fromEnv;
  }
  if (fromConfig) {
    resolution.push('mode: from config');
    return fromConfig;
  }
  resolution.push('mode: built-in default (installed)');
  return 'installed';
}

function resolveGitMode(config, env, resolution) {
  const value = pick({
    envValue: env[ENV_KEYS.gitMode],
    configValue: (config.git || {}).mode,
    defaultValue: 'tool-repo',
    name: 'git.mode',
    resolution,
  });
  if (!GIT_MODES.includes(value)) {
    throw new ConfigError(`Invalid git.mode "${value}". Expected one of: ${GIT_MODES.join(', ')}.`);
  }
  return value;
}

// -------------------------------------------------------------------------------------------------
// resolveRoots
// -------------------------------------------------------------------------------------------------

const memo = new Map();

function memoKey(startDir, env) {
  const envSnapshot = Object.values(ENV_KEYS)
    .map((key) => `${key}=${env[key] || ''}`)
    .join('\x00');
  return `${path.resolve(startDir)}\x00${envSnapshot}`;
}

/**
 * @typedef {Object} PlatformRoots
 * @property {string} toolRoot   Absolute POSIX. The agentic-testing-tool/ folder.
 * @property {string} dataRoot   Absolute POSIX. Every process artifact lives under here.
 * @property {string} coreRoot   Absolute POSIX. `${toolRoot}/platform_core`.
 * @property {string} targetRoot Absolute POSIX. Host project root; === toolRoot when self-hosted.
 * @property {'installed'|'self-hosted'} mode
 * @property {string|null} configPath
 * @property {{mode: string, commitBaseline: boolean}} git
 * @property {{automationRoot: string|null, testDirs: object, writeAllowlist: string[],
 *             readDenylist: string[], detectedStack: object|null}} target
 * @property {string|null} automationProjectRoot Absolute POSIX. The single authoritative automation project,
 *             or null when none is configured (there is NO default). Lives OUTSIDE the data root. Automation
 *             operations must obtain it through requireAutomationRoot(), never from this field directly.
 * @property {{configured: boolean, source: 'argument'|'env'|'config'|null, configuredAs: string|null,
 *             root: string|null, status: string, rootId: string|null, recordedPath: string|null,
 *             detail: string|null}} automation  Identity state of the Automation Root.
 *             status: unconfigured | unrecorded | verified | relocation-pending | missing | identity-invalid.
 * @property {boolean} canWriteTarget  Fail-closed: false unless an allowlist is configured.
 * @property {string[]} resolution     Ordered provenance, one line per decision.
 */

/**
 * Resolve every root the platform uses.
 *
 * @param {Object} [opts]
 * @param {string} [opts.startDir]  Where to begin the Tool Root walk-up. Defaults to this module's
 *                                  own directory, so resolution never depends on process.cwd().
 * @param {Object} [opts.env]       Defaults to process.env. Injectable for tests.
 * @param {Object} [opts.fs]        Defaults to require('fs'). Injectable for tests.
 * @param {boolean} [opts.fresh]    Bypass the memo.
 * @param {string} [opts.toolRoot]  Explicit override (highest precedence).
 * @param {string} [opts.dataRoot]  Explicit override (highest precedence).
 * @param {string} [opts.targetRoot] Explicit override (highest precedence).
 * @returns {PlatformRoots}
 */
function resolveRoots(opts = {}) {
  const roots = resolveRootsUnguarded(opts);
  // M-OLD1: an installation in the Phase 4 protocol answers only positively classified callers.
  require('./callerGuard').assertCaller(roots.toolRoot, opts, opts.fs || fs);
  return roots;
}

function resolveRootsUnguarded(opts = {}) {
  const env = opts.env || process.env;
  const fsImpl = opts.fs || fs;
  const startDir = opts.startDir || __dirname;

  const key = memoKey(startDir, env);
  const canMemo = !opts.fresh && !opts.fs && !opts.toolRoot && !opts.dataRoot && !opts.targetRoot && !opts.automationProjectRoot;
  if (canMemo && memo.has(key)) return memo.get(key);

  const resolution = [];

  // --- Tool Root -------------------------------------------------------------------------------
  let toolRoot;
  if (opts.toolRoot) {
    toolRoot = normalize(opts.toolRoot);
    resolution.push('toolRoot: from explicit argument');
  } else if (env[ENV_KEYS.toolRoot]) {
    toolRoot = normalize(env[ENV_KEYS.toolRoot]);
    if (!hasMarker(toolRoot, fsImpl)) {
      throw new ConfigError(
        `${ENV_KEYS.toolRoot} points at "${toolRoot}", which contains none of the expected ` +
          `markers (${MARKERS.map((m) => m.split(path.sep).join('/')).join(', ')}).`,
      );
    }
    resolution.push(`toolRoot: from env ${ENV_KEYS.toolRoot}`);
  } else {
    const found = findToolRoot(startDir, fsImpl);
    toolRoot = found.toolRoot;
    resolution.push(`toolRoot: marker walk-up from ${normalize(startDir)}`);
  }

  // --- Config ----------------------------------------------------------------------------------
  const { config, configPath, notes: configNotes } = loadConfig(toolRoot, env, fsImpl, resolution);
  const mode = resolveMode(config, env, resolution);
  const targetConfig = config.target || {};

  // --- Data Root -------------------------------------------------------------------------------
  const dataRootRaw = pick({
    argValue: opts.dataRoot,
    envValue: env[ENV_KEYS.dataRoot],
    configValue: config.dataRoot,
    defaultValue: DEFAULT_DATA_DIRNAME,
    name: 'dataRoot',
    resolution,
  });
  const dataRoot = normalize(path.resolve(toolRoot, dataRootRaw));
  if (!isWithin(toolRoot, dataRoot)) {
    throw new ConfigError(
      `dataRoot "${dataRoot}" resolves outside the Tool Root "${toolRoot}". Process artifacts must ` +
        'live under the Tool Root (pipeline.md §13.1).',
    );
  }

  // --- Target Root -----------------------------------------------------------------------------
  // Never inferred at runtime. Init-time walk-up heuristics live in tools/init, where a human
  // confirms them; a stage that silently guessed a target root could write into the wrong repo.
  const targetRootRaw = pick({
    argValue: opts.targetRoot,
    envValue: env[ENV_KEYS.targetRoot],
    configValue: config.targetRoot,
    defaultValue: null,
    name: 'targetRoot',
    resolution,
  });

  let targetRoot;
  if (mode === 'self-hosted') {
    if (targetRootRaw !== null && targetRootRaw !== undefined) {
      const declared = normalize(path.resolve(configPath ? path.dirname(configPath) : toolRoot, targetRootRaw));
      if (declared !== toolRoot) {
        throw new ConfigError(
          `mode is "self-hosted" but targetRoot "${declared}" is not the Tool Root "${toolRoot}". ` +
            'In self-hosted mode the two are the same root; omit targetRoot or set it to ".".',
        );
      }
    }
    targetRoot = toolRoot;
    resolution.push('targetRoot: self-hosted — equals toolRoot');
  } else if (targetRootRaw === null || targetRootRaw === undefined) {
    throw new ConfigError(
      'targetRoot is not configured — from a clone of the platform repository, run ' +
        '`node bin/agentic-testing.js init --target <your project root>` (or scripts/init.sh / scripts/init.ps1). ' +
        'The platform will not infer the Target Project from the current working directory.',
    );
  } else {
    // Relative to the config file's own directory, so a config can be moved with its tool folder.
    const base = configPath ? path.dirname(configPath) : toolRoot;
    targetRoot = normalize(path.resolve(base, targetRootRaw));

    if (targetRoot === toolRoot) {
      throw new ConfigError(
        `targetRoot "${targetRoot}" equals the Tool Root. If you intend to test this repository ` +
          'itself, set "mode": "self-hosted".',
      );
    }
    if (isWithin(toolRoot, targetRoot)) {
      throw new ConfigError(
        `targetRoot "${targetRoot}" is inside the Tool Root "${toolRoot}". The Target Project ` +
          'contains the tool, never the other way around.',
      );
    }
    if (!isWithin(targetRoot, toolRoot)) {
      resolution.push('targetRoot: detached — the Tool Root is not inside the Target Project');
    }
  }

  // --- Target access policy --------------------------------------------------------------------
  const writeAllowlist = Array.isArray(targetConfig.writeAllowlist) ? targetConfig.writeAllowlist.slice() : [];
  const readDenylist = BUILTIN_READ_DENYLIST.concat(
    Array.isArray(targetConfig.readDenylist) ? targetConfig.readDenylist : [],
  );
  const canWriteTarget = writeAllowlist.length > 0;
  resolution.push(
    canWriteTarget
      ? `target writes: enabled by ${writeAllowlist.length} allowlist pattern(s)`
      : 'target writes: DISABLED (fail-closed — no writeAllowlist configured)',
  );

  // --- Automation Root ---------------------------------------------------------------------------
  // Configured in exactly one place (platform.config.json). An argument or the environment may OVERRIDE it for
  // one process, but an override gets the same structural checks and the same identity check as the config
  // value — it cannot be used to point an automation operation at a different project unnoticed.
  const automationConfigured = (config.automation || {}).projectRoot;
  const automationEnv = env[ENV_KEYS.automationRoot];
  const isSet = (v) => typeof v === 'string' && v.trim() !== '';
  let automationRaw = null;
  let automationSource = null;
  if (isSet(opts.automationProjectRoot)) {
    automationRaw = opts.automationProjectRoot;
    automationSource = 'argument';
  } else if (isSet(automationEnv)) {
    automationRaw = automationEnv;
    automationSource = 'env';
  } else if (isSet(automationConfigured)) {
    automationRaw = automationConfigured;
    automationSource = 'config';
  }
  // Which identity model applies (shared / legacy / none) — decided by which files exist in the DATA root, never
  // by the code location. A developer's adopted machine-local path replaces the shared configured path for them only.
  const identityModel = sharedIdentity.loadModel(dataRoot, fsImpl);
  if (automationSource === 'config' && identityModel.local && identityModel.shared
    && identityModel.local.automationRootId === identityModel.shared.automationRootId && isSet(identityModel.local.localProjectRoot)) {
    automationRaw = identityModel.local.localProjectRoot;
    automationSource = 'local';
  }
  const expectedRootId = isSet(env[ENV_KEYS.automationRootId]) ? env[ENV_KEYS.automationRootId].trim() : null;
  resolution.push(
    automationSource
      ? `automation.projectRoot: from ${automationSource === 'argument' ? 'explicit argument' : automationSource}`
      : 'automation.projectRoot: not configured — automation operations will refuse with AUTOMATION_ROOT_NOT_CONFIGURED; other stages are unaffected',
  );
  if (automationSource === 'local') {
    resolution.push(`automation.projectRoot: this machine's adopted local path "${automationRaw}" replaces the shared value "${automationConfigured}" for this developer only`);
  } else if (automationSource && automationSource !== 'config' && isSet(automationConfigured)) {
    resolution.push(`automation.projectRoot: the ${automationSource} override replaces the configured value "${automationConfigured}" — identity validation still applies`);
  }

  let automationProjectRoot = null;
  let automation = Object.freeze({
    configured: false, source: null, configuredAs: null, root: null,
    status: 'unconfigured', rootId: null, recordedPath: null, detail: null,
  });
  if (automationRaw !== null) {
    // Relative to the config file's directory (an override is relative to the same base), so a config travels
    // with its tool folder.
    automationProjectRoot = normalize(
      path.resolve(configPath ? path.dirname(configPath) : toolRoot, automationRaw),
    );
    const candidate = identity.inspectCandidate(automationProjectRoot, { toolRoot, dataRoot, fs: fsImpl });
    if (!candidate.ok) {
      // An unsafe/unusable automation root is an AUTOMATION-specific problem: report it as status 'invalid' instead
      // of throwing, so every non-automation stage keeps working. Only requireAutomationRoot() refuses (code
      // AUTOMATION_ROOT_INVALID). `automationProjectRoot` stays null so nothing can use the unsafe path by accident.
      const detail = `automation.projectRoot "${automationProjectRoot}" is not usable: ${candidate.problems.join('; ')}. ` +
        'The automation project is a separate project the tool reads and writes, never the tool itself.';
      resolution.push(`automation.projectRoot: INVALID - ${candidate.problems.join('; ')} (automation operations refuse with AUTOMATION_ROOT_INVALID; other stages are unaffected)`);
      automation = Object.freeze({
        configured: true,
        source: automationSource,
        configuredAs: automationRaw,
        root: null,
        attemptedRoot: automationProjectRoot,
        status: 'invalid',
        rootId: null,
        recordedPath: null,
        detail,
      });
      automationProjectRoot = null;
    } else {
      let identityState;
      if (identityModel.model === 'shared') {
        identityState = sharedIdentity.evaluateShared({ rootPath: automationProjectRoot, loaded: identityModel, expectedId: expectedRootId, fs: fsImpl });
      } else {
        // 'legacy' (schema-1 automation_root.json) and 'none' behave exactly as before Fix B.
        identityState = { model: identityModel.model, ...identity.evaluateIdentity({ rootPath: automationProjectRoot, dataRoot, fs: fsImpl }) };
        if (expectedRootId && identityState.rootId && expectedRootId !== identityState.rootId) {
          identityState = { ...identityState, status: 'identity-mismatch', detail: `AGENTIC_TESTING_AUTOMATION_ROOT_ID is ${expectedRootId}, but the recorded identity is ${identityState.rootId}` };
        }
      }
      automation = Object.freeze({
        configured: true,
        source: automationSource,
        configuredAs: automationSource === 'local' ? automationConfigured : automationRaw,
        localProjectRoot: automationSource === 'local' ? automationRaw : null,
        root: automationProjectRoot,
        model: identityState.model,
        status: identityState.status,
        rootId: identityState.rootId,
        recordedPath: identityState.recordedPath,
        detail: identityState.detail,
        exists: identityState.exists,
        ephemeralRequested: Boolean(identityState.ephemeralRequested),
        legacySuperseded: Boolean(identityState.legacySuperseded),
        expectedRootId,
      });
      resolution.push(`automation root identity: ${identityState.status}${identityState.rootId ? ` (${identityState.rootId})` : ''} [${identityState.model} model]`);
    }
  }

  const gitMode = resolveGitMode(config, env, resolution);
  const commitBaseline = (config.git || {}).commitBaseline !== false;

  const roots = Object.freeze({
    toolRoot,
    dataRoot,
    coreRoot: normalize(path.join(toolRoot, 'platform_core')),
    targetRoot,
    automationProjectRoot,
    automation,
    mode,
    configPath,
    git: Object.freeze({ mode: gitMode, commitBaseline }),
    target: Object.freeze({
      automationRoot: targetConfig.automationRoot || null,
      testDirs: Object.freeze({ ...(targetConfig.testDirs || {}) }),
      writeAllowlist: Object.freeze(writeAllowlist),
      readDenylist: Object.freeze(readDenylist),
      detectedStack: targetConfig.detectedStack || null,
    }),
    canWriteTarget,
    // Project-level, framework-neutral configuration (projectConfig.js). Never throws; problems are reported.
    project: projectConfig.readProjectConfig(config, { dataRoot, notes: configNotes || [] }),
    resolution: Object.freeze(resolution),
  });

  if (canMemo) memo.set(key, roots);
  return roots;
}

/**
 * THE gate for every automation-dependent operation (4A add-only generation, 5H repairs, target-write
 * classification, the lifecycle CLI). Returns `{ root, status, rootId, source }` or throws an
 * AutomationRootError whose `code` is AUTOMATION_ROOT_NOT_CONFIGURED, ..._RELOCATION_UNCONFIRMED, ..._MISSING
 * or ..._IDENTITY_INVALID. Non-automation stages never call this, so they keep working when it throws.
 *
 * @param {Object} [opts]  Forwarded to resolveRoots (e.g. `automationProjectRoot` for an explicit override —
 *                         which is validated exactly like the configured value).
 */
function requireAutomationRoot(opts = {}) {
  const roots = opts.roots || resolveRoots(opts);
  return identity.assertAutomationRootUsable(roots.automation, roots.automationProjectRoot, {
    intent: opts.intent,
    verifyEphemeral: () => ephemeralAssessment(roots),
  });
}

// Ephemeral (CI) verification scans the project once per process, per root and expected id.
const ephemeralMemo = new Map();
function ephemeralAssessment(roots) {
  // Keyed on the shared evidence too, so a changed shared identity is never judged by a stale assessment.
  const shared = sharedIdentity.readShared(roots.dataRoot);
  const key = `${roots.dataRoot}|${roots.automationProjectRoot}|${roots.automation.expectedRootId}|${JSON.stringify(shared && shared.evidence)}`;
  if (ephemeralMemo.has(key)) return ephemeralMemo.get(key);
  const current = automationEvidence.collectEvidence(roots.automationProjectRoot, { toolRoot: roots.toolRoot });
  const a = automationEvidence.assessEvidence(shared && shared.evidence, current);
  ephemeralMemo.set(key, a);
  return a;
}

/** Clear the memo. For tests and for `doctor` after a config rewrite. */
function clearCache() {
  memo.clear();
  ephemeralMemo.clear();
}

// -------------------------------------------------------------------------------------------------
// Path classification — what enforces pipeline.md §13
// -------------------------------------------------------------------------------------------------

/**
 * Which root does `absPath` belong to, and may the platform write it?
 *
 * Order matters: the Tool Root normally sits INSIDE the Target Project, so a path under the tool
 * folder must classify as 'tool' even though it is also under targetRoot.
 *
 * @param {string} absPath
 * @param {PlatformRoots} [roots]
 * @returns {{root: 'tool'|'data'|'target'|'outside', relative: string|null, writable: boolean,
 *            reason: string}}
 */
function classifyPath(absPath, roots = resolveRoots()) {
  const abs = normalize(absPath);

  const dataRel = relativeWithin(roots.dataRoot, abs);
  if (dataRel !== null) {
    return {
      root: 'data',
      relative: dataRel,
      writable: true,
      reason: 'process artifact under the Tool Root (pipeline.md §13.1)',
    };
  }

  const toolRel = relativeWithin(roots.toolRoot, abs);
  if (toolRel !== null) {
    return {
      root: 'tool',
      relative: toolRel,
      writable: true,
      reason: 'tool code or specification under the Tool Root',
    };
  }

  if (roots.mode === 'installed') {
    const targetRel = relativeWithin(roots.targetRoot, abs);
    if (targetRel !== null) {
      const allowed = roots.canWriteTarget && matchesAny(targetRel, roots.target.writeAllowlist);
      const denied = matchesAny(targetRel, roots.target.readDenylist);
      return {
        root: 'target',
        relative: targetRel,
        writable: allowed && !denied,
        reason: denied
          ? 'matches the Target Project read denylist — never read or written (pipeline.md §13.2)'
          : allowed
            ? 'inside the Target Project write allowlist (pipeline.md §13.3)'
            : roots.canWriteTarget
              ? 'inside the Target Project but outside its write allowlist (pipeline.md §13.3)'
              : 'Target Project writes are disabled — no writeAllowlist configured (fail-closed)',
      };
    }
  }

  return {
    root: 'outside',
    relative: null,
    writable: false,
    reason: 'outside both roots — never read or written (pipeline.md §6 Rule 9)',
  };
}

/** True when the platform may READ `absPath` (denylist is the only read restriction). */
function canRead(absPath, roots = resolveRoots()) {
  const c = classifyPath(absPath, roots);
  if (c.root === 'outside') return false;
  if (c.root === 'target') return !matchesAny(c.relative, roots.target.readDenylist);
  return true;
}

/** True when the platform may WRITE `absPath`. */
function canWrite(absPath, roots = resolveRoots()) {
  return classifyPath(absPath, roots).writable;
}

/**
 * Minimal glob matcher for allow/deny patterns: supports `**`, `*` and `?`. Deliberately
 * dependency-free — this module must not pull in a glob library that every consumer then inherits.
 */
function globToRegExp(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // `**/` may match zero segments, so `**/x` matches a bare `x`.
        if (pattern[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

function matchesAny(relPath, patterns) {
  if (!relPath || !patterns || !patterns.length) return false;
  return patterns.some((pattern) => {
    if (globToRegExp(pattern).test(relPath)) return true;
    // A bare directory pattern covers everything beneath it: "tests/e2e" ⇒ "tests/e2e/a/b.ts".
    if (!pattern.includes('*') && relPath.startsWith(`${pattern.replace(/\/$/, '')}/`)) return true;
    return false;
  });
}

/**
 * Throw unless the installation is coherent enough to run a pipeline stage. Called by `doctor` and
 * at the top of any tool that is about to touch the Target Project.
 * @param {PlatformRoots} [roots]
 */
function assertValidInstall(roots = resolveRoots()) {
  const problems = [];
  for (const p of (roots.project && roots.project.problems) || []) problems.push(`configuration: ${p}`);
  if (!fs.existsSync(roots.toolRoot)) problems.push(`Tool Root does not exist: ${roots.toolRoot}`);
  if (!fs.existsSync(roots.dataRoot)) {
    problems.push(
      `dataRoot does not exist: ${roots.dataRoot} — run \`agentic-testing init\` or restore it from git.`,
    );
  }
  if (roots.mode === 'installed' && !fs.existsSync(roots.targetRoot)) {
    problems.push(`targetRoot does not exist: ${roots.targetRoot}`);
  }
  if (roots.canWriteTarget && !roots.target.automationRoot) {
    problems.push(
      'target.writeAllowlist is set but target.automationRoot is not — the platform would not know ' +
        'where to write generated automation (pipeline.md §13.3).',
    );
  }
  if (problems.length) {
    throw new ConfigError(`Invalid installation:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
  return roots;
}

module.exports = {
  resolveRoots,
  clearCache,
  classifyPath,
  canRead,
  canWrite,
  assertValidInstall,
  requireAutomationRoot,
  AutomationRootError: identity.AutomationRootError,
  AUTOMATION_ROOT_CODES: identity.CODES,
  findToolRoot,
  ConfigError,
  MARKERS,
  CONFIG_FILENAME,
  LOCAL_CONFIG_FILENAME,
  SUPPORTED_CONFIG_VERSION,
  DEFAULT_DATA_DIRNAME,
  BUILTIN_READ_DENYLIST,
  GIT_MODES,
  ENV_KEYS,
  // Exported for tests and for tools that need the same normalization semantics.
  _internals: { normalize, relativeWithin, isWithin, globToRegExp, matchesAny, mergeConfig },
};
