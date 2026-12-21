// Install planning — decides everything, writes nothing.
//
// A strict plan/apply split so `--dry-run` is exact rather than approximate: the plan below is the
// complete list of operations, and apply.js only executes it. Installing into somebody else's
// repository is not a place for "it'll probably be fine".
//
// The plan is also the human-review artifact. Every operation carries a `reason`, so the person
// approving the install can see why each file is being touched (pipeline.md §13.5).

const fs = require('fs');
const path = require('path');

const { detectProject } = require('../mcp/stack_docs/detectProject');
const { mergeGitignore, mergeMcpJson, planSkillInstall, gitignoreLines, toolGitignoreLines } = require('./fragments');
const identity = require('../platform_paths/automationIdentity');
const sharedIdentity = require('../platform_paths/automationSharedIdentity');
const { configuredAsFor } = require('../platform_paths/automationSetup');

const DEFAULT_TOOL_DIR = 'agentic-testing-tool';
const CONFIG_FILENAME = 'platform.config.json';
const MANIFEST_FILENAME = '.install_manifest.json';

/** Copied from the package into the target's tool folder. Data is scaffolded, not copied. */
const TOOL_PAYLOAD_DIRS = ['platform_core', 'workflows_and_pipelines'];

const SKILL_NAMES = [
  'project-context-skill',
  'explorer-skill',
  'test-design-skill',
  'manual-execution-skill',
  'automation-skill',
  'automation-execution-skill',
  'self-healing-skill',
  'reporting-skill',
];

/**
 * The fixed platform_core_data/ shape (pipeline.md §10.4). Every folder is always present, including
 * categories with no entries yet — a stage must never have to create its own output directory, and a
 * missing category folder reads as "this category does not apply" rather than "nothing found yet".
 */
const DATA_DIRS = [
  'runs',
  // The Module Workspace — the durable half of the pipeline's output, one subfolder per module
  // (module_architecture.md §4). Present at install with no modules in it yet, for the same reason
  // every other folder here is: Stage 1 must never have to create its own output directory. The
  // per-module folders themselves are scaffolded by the Module Manager, only after a human has
  // approved the decomposition (module_architecture.md §6.4) — never by install.
  'modules',
  // (automation_baseline removed: the baseline is the external automation.projectRoot project)
  // Everything shared across runs lives under knowledge_base/ (pipeline.md §10.4). A run folder is
  // immutable and scoped to one execution, so anything true of the *project* — inputs, locator
  // knowledge, credentials, supporting requirements — belongs here instead.
  // Knowledge categories. Seven of the original nine (`execution/`, `findings/`, `repair/`, `ui/`,
  // `application/`, `automation/`, plus the supporting `notes/`) were removed on 2026-07-27: each
  // had stood empty since the platform's inception, and the writes that named them now stay in the
  // producing run's own folder (see pipeline.md §10.3). Only the two categories that hold knowledge
  // no run folder can carry remain.
  'knowledge_base/business_rules',
  'knowledge_base/lessons_learned',
  'knowledge_base/browser/screens',
  'knowledge_base/browser/components',
  'knowledge_base/credentials',
  'knowledge_base/requirements/user_stories',
  'knowledge_base/requirements/features',
  'knowledge_base/requirements/epics',
  'knowledge_base/requirements/bugs',
  'knowledge_base/requirements/specifications',
  'knowledge_base/api/postman',
  'knowledge_base/api/swagger',
  'knowledge_base/diagrams',
  ];

/**
 * Documents scaffolded at install under knowledge_base/, the shared-across-runs layer.
 *
 * All but `stack.md` are human-authored inputs. `stack.md` is scaffolded blank and then written by
 * Stage 5 — it is generated, but durable across runs, so it lives here rather than in a run folder.
 */
const DATA_TEMPLATES = [
  'PRD.md',
  'PRD_UserStories.md',
  'run_configuration.md',
  'architecture.md',
  'glossary.md',
  'onboarding.md',
  'automation_framework.md',
  'reference_automation_project.md',
  'stack.md',
];

class InitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InitError';
  }
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function sha256File(abs, fsImpl) {
  return require('crypto').createHash('sha256').update(fsImpl.readFileSync(abs)).digest('hex');
}

/**
 * The SHA-256 of the SKILL.md this platform last wrote for `name`, from the prior install manifest
 * (v1 records it per copy-file operation; v2 adds `skills`). Null when unknown: an unknown skill is
 * treated as customised, which only ever writes alongside (U3).
 */
function installedSkillHash(priorManifest, targetRoot, name) {
  if (!priorManifest) return null;
  if (priorManifest.skills && typeof priorManifest.skills[name] === 'string') return priorManifest.skills[name];
  const want = toPosix(path.join(targetRoot, '.claude', 'skills', name, 'SKILL.md'));
  const ops = Array.isArray(priorManifest.operations) ? priorManifest.operations : [];
  const hit = ops.filter((o) => o && o.op === 'copy-file' && o.path === want && typeof o.sha256 === 'string').pop();
  return hit ? hit.sha256 : null;
}

function readIfExists(abs, fsImpl) {
  try {
    return fsImpl.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Guesses the target project root, for a human to confirm. This is the ONLY place in the platform
 * that infers a target root — at runtime it is always config-declared (pipeline.md §1.1), because a
 * stage that guessed wrong would write into the wrong repository.
 *
 * @returns {{root: string, reason: string}}
 */
function inferTargetRoot(startDir, fsImpl = fs) {
  const start = path.resolve(startDir);

  const markers = [
    { file: '.git', reason: 'nearest ancestor containing .git' },
    { file: 'package.json', reason: 'nearest ancestor containing package.json' },
    { file: 'pom.xml', reason: 'nearest ancestor containing pom.xml' },
    { file: 'build.gradle', reason: 'nearest ancestor containing build.gradle' },
    { file: 'pyproject.toml', reason: 'nearest ancestor containing pyproject.toml' },
    { file: 'go.mod', reason: 'nearest ancestor containing go.mod' },
    { file: 'Gemfile', reason: 'nearest ancestor containing Gemfile' },
    { file: 'composer.json', reason: 'nearest ancestor containing composer.json' },
  ];

  let dir = start;
  for (;;) {
    for (const { file, reason } of markers) {
      if (fsImpl.existsSync(path.join(dir, file))) return { root: toPosix(dir), reason };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return { root: toPosix(start), reason: 'no project marker found — defaulting to the given directory' };
}

/**
 * Builds the complete install plan.
 *
 * @param {Object} opts
 * @param {string} opts.packageRoot   Where the platform's own files live (the clone or npm package).
 * @param {string} opts.targetRoot    The host project.
 * @param {string} [opts.toolDir]     Folder name inside the target. Default 'agentic-testing-tool'.
 * @param {'auto'|'brownfield'|'greenfield'} [opts.mode]
 * @param {string} [opts.testDir]     Override the detected automation directory.
 * @param {string} [opts.framework]   Override the detected framework.
 * @param {'tool-repo'|'host-repo'|'off'} [opts.gitMode]
 * @param {boolean} [opts.mcp]        Register MCP servers. Default true.
 * @param {boolean} [opts.context7]   Include the context7 server. Default true.
 * @param {boolean} [opts.sheenKnowledge] Include the sheen-knowledge server. Opt-in: default false.
 * @param {string[]|'all'|'none'} [opts.skills]
 * @param {boolean} [opts.force]      Overwrite differing skills. NEVER applies to platform_core_data/.
 * @param {boolean} [opts.allowDetached] Permit a tool folder outside the target.
 * @param {{mode: 'existing'|'new', path: string}} [opts.automationProject] The Automation Root the person chose
 *        (`--automation-root` / `--new-automation-root` / the interactive prompt). Never defaulted: absent means
 *        "leave it unconfigured" (or keep what the existing config already says).
 * @param {string} [opts.cwd]  Base for a relative automationProject.path. Default process.cwd().
 * @param {object} [opts.fs]
 * @returns {object} the plan
 */
function buildPlan(opts) {
  const fsImpl = opts.fs || fs;
  const packageRoot = path.resolve(opts.packageRoot);
  const targetRoot = path.resolve(opts.targetRoot);
  const toolDir = opts.toolDir || DEFAULT_TOOL_DIR;
  const toolRoot = path.join(targetRoot, toolDir);
  const gitMode = opts.gitMode || 'tool-repo';

  assertPaths({ packageRoot, targetRoot, toolRoot, allowDetached: opts.allowDetached, fsImpl });

  // --- Detect --------------------------------------------------------------------------------
  // The tool folder is excluded from detection: on a re-install it already contains the platform's
  // own `__tests__` directories, and without this the platform would report its own tests as the
  // host project's test suite — and then write generated automation into them.
  const detected = detectProject(targetRoot, { fs: fsImpl, exclude: [toolDir] });
  const mode = resolveMode(opts.mode, detected);
  const greenfield = mode === 'greenfield';

  const automationRoot = opts.testDir || detected.automationRoot;
  const framework = opts.framework || detected.recommended.framework;

  // --- Reinstall? ----------------------------------------------------------------------------
  const manifestPath = path.join(toolRoot, MANIFEST_FILENAME);
  let priorManifest = null;
  if (fsImpl.existsSync(manifestPath)) {
    try { priorManifest = JSON.parse(readIfExists(manifestPath, fsImpl) || '{}'); } catch (err) {
      // QA N-1: a clear refusal instead of a raw SyntaxError. The installer owns this file; nothing is changed.
      throw new InitError(`${toPosix(manifestPath)} cannot be read as JSON (${err.message}). It records what the platform installed, so nothing was changed. Restore it from a backup, or from .upgrade/<last transaction>/old/ if one holds it, then retry; \`agentic-testing doctor\` shows the installation's state.`);
    }
  }

  const operations = [];
  const warnings = [];
  const notes = [];

  // --- Tool code -----------------------------------------------------------------------------
  // An existing installation is never deleted-then-copied (U4). Its tool folders are replaced by ONE
  // journalled staged swap (`swap-dirs`, executed by init/txn); a fresh install copies into absent
  // folders. The two cases never mix: a half-present payload is refused rather than guessed at.
  const present = TOOL_PAYLOAD_DIRS.filter((dir) => fsImpl.existsSync(path.join(toolRoot, dir)));
  for (const dir of TOOL_PAYLOAD_DIRS) {
    const source = path.join(packageRoot, dir);
    if (!fsImpl.existsSync(source)) {
      throw new InitError(`Package is incomplete: ${toPosix(source)} does not exist.`);
    }
  }
  if (present.length > 0 && present.length < TOOL_PAYLOAD_DIRS.length) {
    throw new InitError(
      `The tool folder holds only ${present.join(', ')} of ${TOOL_PAYLOAD_DIRS.join(', ')} — an ` +
        'interrupted or damaged installation. Run `agentic-testing doctor` first; nothing was changed.',
    );
  }
  if (present.length === TOOL_PAYLOAD_DIRS.length) {
    operations.push({
      op: 'swap-dirs',
      dirs: TOOL_PAYLOAD_DIRS.map((dir) => ({
        from: toPosix(path.join(packageRoot, dir)),
        to: toPosix(path.join(toolRoot, dir)),
      })),
      reason: 'tool code — replaced by a staged, journalled swap; the old folders are archived, never deleted',
    });
  } else {
    for (const dir of TOOL_PAYLOAD_DIRS) {
      operations.push({
        op: 'copy-dir',
        from: toPosix(path.join(packageRoot, dir)),
        to: toPosix(path.join(toolRoot, dir)),
        reason: `${dir} is tool code — copied on a fresh install`,
      });
    }
  }

  // --- Data scaffold -------------------------------------------------------------------------
  // platform_core_data/ is the one thing install never overwrites: it holds the team's PRD and every
  // artifact the pipeline has produced. --force does not apply here, by design.
  const dataRoot = path.join(toolRoot, 'platform_core_data');
  const dataExists = fsImpl.existsSync(dataRoot);

  if (dataExists) {
    notes.push(
      `platform_core_data/ already exists and will not be touched — it holds your PRD and every ` +
        'artifact produced so far. Missing folders from the fixed shape will be added.',
    );
  }

  for (const rel of DATA_DIRS) {
    const abs = path.join(dataRoot, rel);
    if (fsImpl.existsSync(abs)) continue;
    operations.push({
      op: 'mkdir',
      to: toPosix(abs),
      keep: true,
      reason: 'fixed platform_core_data/ shape (pipeline.md §10.4) — always present, even when empty',
    });
  }

  // Platform Knowledge ships WITH the tool and survives retargeting (pipeline.md §10.6), so it is
  // copied from the package rather than scaffolded empty.
  const patternsSource = path.join(packageRoot, 'platform_core_data', 'knowledge_base', 'patterns');
  const patternsTarget = path.join(dataRoot, 'knowledge_base', 'patterns');
  if (fsImpl.existsSync(patternsSource) && !fsImpl.existsSync(patternsTarget)) {
    operations.push({
      op: 'copy-dir',
      from: toPosix(patternsSource),
      to: toPosix(patternsTarget),
      reason: 'Platform Knowledge ships with the tool and survives retargeting (pipeline.md §10.6)',
    });
  }

  for (const file of DATA_TEMPLATES) {
    const abs = path.join(dataRoot, 'knowledge_base', file);
    if (fsImpl.existsSync(abs)) continue;
    operations.push({
      op: 'write-template',
      template: file,
      to: toPosix(abs),
      reason:
        file === 'stack.md'
          ? 'blank stack record — written by Stage 5, shared across every run'
          : 'blank input document for the team to fill in',
    });
  }

  const credentialsTemplate = path.join(
    dataRoot, 'knowledge_base', 'credentials', 'credentials.template.json',
  );
  if (!fsImpl.existsSync(credentialsTemplate)) {
    operations.push({
      op: 'write-template',
      template: 'credentials.template.json',
      to: toPosix(credentialsTemplate),
      reason: 'credential template — the real credentials.json is created by a human, never committed',
    });
  }

  // --- Automation Root -----------------------------------------------------------------------
  const automationProject = planAutomationProject({ opts, toolRoot, dataRoot, fsImpl, operations, notes });

  // --- Config --------------------------------------------------------------------------------
  const config = buildConfig({
    targetRoot, toolRoot, automationRoot, framework, detected, greenfield, gitMode, opts,
    automation: automationProject.automationBlock,
  });
  // U2: the team's platform.config.json is written only when absent — never regenerated. On a
  // reinstall the freshly detected values are reported as a suggestion, not applied.
  const configPath = path.join(toolRoot, CONFIG_FILENAME);
  if (fsImpl.existsSync(configPath)) {
    notes.push(
      `${CONFIG_FILENAME} exists and is kept byte-for-byte. Detected values are not applied; ` +
        'compare with `agentic-testing detect` and edit it yourself if needed.',
    );
  } else {
    operations.push({
      op: 'write-config',
      to: toPosix(configPath),
      config,
      reason: 'wires the two roots and the target access policy (pipeline.md §13.1)',
    });
  }

  // --- Skills --------------------------------------------------------------------------------
  const wantedSkills = resolveSkills(opts.skills);
  const skillState = {};
  for (const name of wantedSkills) {
    const source = path.join(packageRoot, '.claude', 'skills', name, 'SKILL.md');
    if (!fsImpl.existsSync(source)) {
      warnings.push(`Skill ${name} is missing from the package and will be skipped.`);
      continue;
    }
    const targetFile = path.join(targetRoot, '.claude', 'skills', name, 'SKILL.md');
    const currentContent = readIfExists(targetFile, fsImpl);
    const installedHash = installedSkillHash(priorManifest, targetRoot, name);
    const currentHash = currentContent === null ? null : sha256File(targetFile, fsImpl);
    const decision = planSkillInstall({
      name,
      sourceContent: readIfExists(source, fsImpl),
      currentContent,
      force: Boolean(opts.force),
      installedHash,
      currentHash,
    });
    // D4: what the install manifest must record for this Skill whatever happens to the copy below — the
    // live file when it is the shipped one, otherwise the baseline the team's version derives from.
    skillState[name] = { action: decision.action, installedHash, currentHash };

    if (decision.action === 'skip-identical') {
      notes.push(`Skill ${name}: ${decision.note}`);
      continue;
    }
    if (decision.action === 'write-new-alongside') {
      warnings.push(`Skill ${name} ${decision.note}. Review and merge it yourself.`);
    }
    operations.push({
      op: 'copy-file',
      from: toPosix(source),
      to: toPosix(path.join(targetRoot, decision.targetFile)),
      skill: name,
      skillAction: decision.action,
      expectSha: decision.expectSha || null,
      reason: `Claude Code discovers skills in .claude/skills/ — ${decision.note}`,
    });
  }

  // --- Fragments -----------------------------------------------------------------------------
  const gitignorePath = path.join(targetRoot, '.gitignore');
  const gitignore = mergeGitignore(readIfExists(gitignorePath, fsImpl), { toolDir, gitMode });
  if (gitignore.changed) {
    operations.push({
      op: 'write-file',
      to: toPosix(gitignorePath),
      content: gitignore.content,
      reason: `.gitignore — ${gitignore.action}, additive inside markers only (pipeline.md §13.5)`,
    });
  } else {
    notes.push(`.gitignore: ${gitignore.action} — no change needed.`);
  }
  if (gitMode === 'tool-repo') {
    // The host ignores the whole tool folder; its nested repository needs its own rules for the version
    // store and history, and for each user's Sheen Knowledge token file, or they would be committed
    // there. In host-repo mode the host's .gitignore already covers the token file.
    const toolGitignorePath = path.join(toolRoot, '.gitignore');
    const lines = [...gitignoreLines({ toolDir, gitMode, scope: 'tool' }), ...toolGitignoreLines()];
    const toolGitignore = mergeGitignore(readIfExists(toolGitignorePath, fsImpl), { lines });
    if (toolGitignore.changed) {
      operations.push({
        op: 'write-file',
        to: toPosix(toolGitignorePath),
        content: toolGitignore.content,
        reason: `${toolDir}/.gitignore — ${toolGitignore.action}: the version store and the Sheen Knowledge token file stay untracked`,
      });
    }
  }

  if (opts.mcp !== false) {
    const mcpPath = path.join(targetRoot, '.mcp.json');
    const mcp = mergeMcpJson(readIfExists(mcpPath, fsImpl), {
      includeContext7: opts.context7 !== false,
      includeSheenKnowledge: opts.sheenKnowledge === true,
      toolDir: toPosix(path.relative(targetRoot, toolRoot)),
    });
    if (mcp.error) {
      warnings.push(`${mcp.error}\n${JSON.stringify(mcp.fragment, null, 2)}`);
    } else if (mcp.changed) {
      operations.push({
        op: 'write-file',
        to: toPosix(mcpPath),
        content: mcp.content,
        reason: `.mcp.json — registers ${mcp.added.join(', ')}; existing keys untouched`,
      });
      if (mcp.existing.length) {
        notes.push(`.mcp.json: left your existing ${mcp.existing.join(', ')} definition(s) alone.`);
      }
    } else {
      notes.push(`.mcp.json: ${mcp.action} — no change needed.`);
    }
  }

  // --- Git mode ------------------------------------------------------------------------------
  if (gitMode === 'tool-repo' && !fsImpl.existsSync(path.join(toolRoot, '.git'))) {
    operations.push({
      op: 'git-init',
      to: toPosix(toolRoot),
      reason:
        'the tool folder gets its own repository, so baseline merge protection works and no commit ' +
        "ever lands in the host's history (pipeline.md §13.9)",
    });
  }
  if (gitMode === 'host-repo') {
    warnings.push(
      'git.mode is "host-repo": the platform will commit its process artifacts into THIS ' +
        "repository's history, restricted to paths under platform_core_data/. Use --git-mode " +
        'tool-repo to keep them in a nested repository instead.',
    );
  }
  if (gitMode === 'off') {
    warnings.push(
      'git.mode is "off": the automation baseline gets no three-way-merge protection, so ' +
        'concurrent-run conflicts cannot be detected (pipeline.md §13.9).',
    );
  }

  // --- Greenfield ----------------------------------------------------------------------------
  if (greenfield) {
    notes.push(
      'Greenfield: no existing test suite was found. The pipeline will scaffold test ' +
        'INFRASTRUCTURE only — the test directory, the framework config, and one example smoke ' +
        'test. It never scaffolds the application (pipeline.md §13.6).',
    );
  }
  if (!greenfield && detected.testDirs.primary) {
    notes.push(
      `Brownfield: generated automation will match ${detected.testDirs.primary.path} — ` +
        `${detected.recommended.conventions.fileNaming || 'existing naming'}, ` +
        `${detected.recommended.language || 'detected language'}.`,
    );
  }

  operations.push({
    op: 'write-manifest',
    to: toPosix(manifestPath),
    reason: 'records every install-time write, so upgrade and uninstall know what the platform owns',
  });

  for (const w of detected.warnings) warnings.push(w);

  return {
    packageRoot: toPosix(packageRoot),
    targetRoot: toPosix(targetRoot),
    toolRoot: toPosix(toolRoot),
    toolDir,
    mode,
    greenfield,
    gitMode,
    framework,
    automationRoot,
    automationProject: { state: automationProject.state, path: automationProject.path, configuredAs: automationProject.configuredAs, createDir: automationProject.createDir, recordIdentity: automationProject.recordIdentity },
    detected,
    config,
    operations,
    skillState,
    warnings,
    notes,
    reinstall: Boolean(priorManifest),
    priorManifest,
    // What the person chose at install time, recorded in the manifest so that `upgrade` re-applies it
    // instead of falling back to defaults (an upgrade must not re-add .mcp.json after --no-mcp).
    installOptions: {
      mcp: opts.mcp !== false,
      context7: opts.context7 !== false,
      skills: Array.isArray(opts.skills) ? opts.skills.join(',') : (opts.skills || 'all'),
    },
  };
}

/** The `automation` block of an existing platform.config.json in `toolRoot`, or null. */
function readExistingAutomation(toolRoot, fsImpl = fs) {
  const raw = readIfExists(path.join(toolRoot, CONFIG_FILENAME), fsImpl);
  if (raw === null) return null;
  try {
    const block = JSON.parse(raw).automation;
    return block && typeof block === 'object' ? block : null;
  } catch {
    return null; // an unparsable config is reported by the resolver, not guessed at here
  }
}

/**
 * Decides what install does about the Automation Root. It NEVER picks a folder by itself:
 *   - a root the person chose (flag or prompt) is validated and, if it is new, created only when the plan is applied;
 *   - an existing config's `automation` block is preserved verbatim (and a conflicting choice is refused — changing
 *     the Automation Root is `agentic-testing automation-root set`, not a side effect of install/upgrade);
 *   - otherwise the root stays UNCONFIGURED, which is valid: only automation operations refuse.
 */
function planAutomationProject({ opts, toolRoot, dataRoot, fsImpl, operations, notes }) {
  const existing = readExistingAutomation(toolRoot, fsImpl);
  const existingRaw = existing && typeof existing.projectRoot === 'string' && existing.projectRoot.trim() ? existing.projectRoot : null;
  const choice = opts.automationProject && opts.automationProject.path ? opts.automationProject : null;
  const configPath = path.join(toolRoot, CONFIG_FILENAME);

  if (!choice) {
    if (existing) {
      notes.push(
        existingRaw
          ? `Automation Root: keeping the configured "${existingRaw}" exactly as it is (install never changes it).`
          : 'Automation Root: the existing "automation" block has no projectRoot — kept as is; the root stays unconfigured.',
      );
      return { state: existingRaw ? 'preserved' : 'unconfigured', path: existingRaw, configuredAs: existingRaw, createDir: false, recordIdentity: false, automationBlock: existing };
    }
    notes.push(
      'Automation Root: NOT configured. Every stage that does not write automation code works; automation operations ' +
        'refuse with AUTOMATION_ROOT_NOT_CONFIGURED until you run `agentic-testing automation-root set --path <existing project>` ' +
        '(or `--new <folder>`). Install never picks a folder for you.',
    );
    return { state: 'unconfigured', path: null, configuredAs: null, createDir: false, recordIdentity: false, automationBlock: null };
  }

  const abs = path.resolve(opts.cwd || process.cwd(), choice.path);
  const cand = identity.inspectCandidate(abs, { toolRoot, dataRoot, fs: fsImpl });
  if (!cand.ok) {
    throw new InitError(`The Automation Root ${cand.path} cannot be used: ${cand.problems.join('; ')}.`);
  }
  const createNew = choice.mode === 'new';
  if (createNew && cand.exists && cand.empty === false) {
    throw new InitError(`${cand.path} already exists and is not empty — it looks like an existing project. Use --automation-root to select it instead of --new-automation-root.`);
  }
  if (!createNew && !cand.exists) {
    throw new InitError(`${cand.path} does not exist. Use --new-automation-root to create a new folder, or give the path of an existing automation project.`);
  }
  for (const w of cand.warnings) notes.push(`Automation Root ${cand.path} ${w}.`);

  const configuredAs = configuredAsFor(configPath, abs);
  if (existingRaw) {
    const existingAbs = path.resolve(toolRoot, existingRaw);
    const same = identity._internals.fold(identity.canonicalPath(existingAbs, fsImpl)) === identity._internals.fold(identity.canonicalPath(abs, fsImpl));
    if (!same) {
      throw new InitError(
        `This installation already has an Automation Root configured ("${existingRaw}"). Install/upgrade never changes it. ` +
          'To change it deliberately, run `agentic-testing automation-root set` (which asks you to say whether it is the same project moved or a different one).',
      );
    }
    notes.push(`Automation Root: "${existingRaw}" is already configured — kept.`);
    return { state: 'preserved', path: existingRaw, configuredAs: existingRaw, createDir: false, recordIdentity: false, automationBlock: existing };
  }

  // Any existing identity (legacy automation_root.json or the shared automation_identity.json) is left untouched.
  const recordExists = Boolean(readIfExists(identity.recordPath(dataRoot), fsImpl)) || Boolean(readIfExists(sharedIdentity.sharedPath(dataRoot), fsImpl));
  if (createNew && !cand.exists) {
    operations.push({
      op: 'mkdir',
      to: toPosix(abs),
      reason: 'the new Automation Root folder you chose — created only when this plan is applied',
    });
  }
  if (!recordExists) {
    operations.push({
      op: 'record-automation-identity',
      rootPath: toPosix(abs),
      configuredAs,
      dataRoot: toPosix(dataRoot),
      toolRoot: toPosix(toolRoot),
      to: toPosix(sharedIdentity.sharedPath(dataRoot)),
      local: toPosix(sharedIdentity.localPath(dataRoot)),
      reason: 'establishes a stable identity (automationRootId): shared and path-free in automation_identity.json (commit it), the machine-local location in the Git-ignored .local/ folder — nothing is written inside the automation project',
    });
  } else {
    notes.push(`Automation Root: an identity (${identity.RECORD_FILENAME} or ${sharedIdentity.SHARED_FILENAME}) already exists and is left untouched; if it records a different location, the resolver will report relocation-pending (or unadopted on a new machine) until you confirm it.`);
  }
  return {
    state: 'configured',
    path: toPosix(abs),
    configuredAs,
    createDir: createNew && !cand.exists,
    recordIdentity: !recordExists,
    automationBlock: { projectRoot: configuredAs },
  };
}

function renderAutomationProject(p) {
  if (!p || p.state === 'unconfigured') return '(not configured — automation stages will refuse until you set one)';
  if (p.state === 'preserved') return `${p.configuredAs} (existing configuration kept)`;
  return `${p.path}${p.createDir ? ' (new folder, created on apply)' : ''}`;
}

function assertPaths({ packageRoot, targetRoot, toolRoot, allowDetached, fsImpl }) {
  if (!fsImpl.existsSync(targetRoot)) {
    throw new InitError(`Target project does not exist: ${toPosix(targetRoot)}`);
  }
  if (path.resolve(packageRoot) === path.resolve(toolRoot)) {
    throw new InitError(
      'The package root and the install destination are the same directory — installing the ' +
        'platform into itself. Run init from the target project, or pass --target.',
    );
  }
  const relToTarget = path.relative(targetRoot, toolRoot);
  const inside = relToTarget && !relToTarget.startsWith('..') && !path.isAbsolute(relToTarget);
  if (!inside && !allowDetached) {
    throw new InitError(
      `The tool folder (${toPosix(toolRoot)}) would sit outside the target project ` +
        `(${toPosix(targetRoot)}). Pass --allow-detached if that is deliberate.`,
    );
  }
}

function resolveMode(requested, detected) {
  if (requested === 'brownfield' || requested === 'greenfield') return requested;
  return detected.greenfield ? 'greenfield' : 'brownfield';
}

function resolveSkills(requested) {
  if (requested === 'none') return [];
  if (!requested || requested === 'all') return SKILL_NAMES;
  const names = (Array.isArray(requested) ? requested : String(requested).split(','))
    .map((s) => String(s).trim())
    .filter(Boolean);
  // Names become path segments under .claude/skills/, so only the platform's own Skills are accepted.
  const unknown = names.filter((n) => !SKILL_NAMES.includes(n));
  if (unknown.length) {
    throw new InitError(`Unknown Skill name(s): ${unknown.join(', ')}. Known: ${SKILL_NAMES.join(', ')}, or all / none.`);
  }
  return names;
}

function buildConfig({ targetRoot, toolRoot, automationRoot, framework, detected, greenfield, gitMode, opts, automation }) {
  // Relative to the config file's own directory, so the tool folder can be moved wholesale.
  const relTarget = toPosix(path.relative(toolRoot, targetRoot)) || '..';

  const writeAllowlist = [];
  if (automationRoot) {
    writeAllowlist.push(`${automationRoot.replace(/\/+$/, '')}/**`);
    // The framework's config file is allowlisted only when the project has none — an existing
    // config belongs to the team and changing it needs per-run approval (pipeline.md §13.3 item 3).
    for (const extra of detected.recommended.writeAllowlist) {
      if (!extra.endsWith('/**') && !writeAllowlist.includes(extra)) writeAllowlist.push(extra);
    }
  }

  return {
    $schema: './platform_core/tools/platform_paths/platform.config.schema.json',
    configVersion: 1,
    mode: 'installed',
    targetRoot: relTarget,
    dataRoot: 'platform_core_data',
    // Present only when an Automation Root is configured. NEVER invented here, and an existing block is carried over
    // verbatim, so a re-install or upgrade cannot drop or change the project's configured Automation Root.
    ...(automation ? { automation } : {}),
    target: {
      testDirs: detected.recommended.testDirs,
      automationRoot: automationRoot || null,
      writeAllowlist,
      readDenylist: [],
      detectedStack: {
        detectedAt: null, // stamped by apply.js, which owns the clock
        ecosystems: detected.stack.ecosystems,
        frameworks: framework ? [framework] : [],
        greenfield,
      },
    },
    git: { mode: gitMode, commitBaseline: opts.commitBaseline !== false },
  };
}

/** Human-readable rendering of a plan — what `--dry-run` prints. */
function renderPlan(plan) {
  const lines = [];
  lines.push(`Target project:  ${plan.targetRoot}`);
  lines.push(`Install into:    ${plan.toolRoot}`);
  lines.push(`Mode:            ${plan.mode}${plan.reinstall ? ' (reinstall)' : ''}`);
  lines.push(`Framework:       ${plan.framework || '(none resolved)'}`);
  lines.push(`Automation dir:  ${plan.automationRoot || '(none)'}`);
  lines.push(`Automation root: ${renderAutomationProject(plan.automationProject)}`);
  lines.push(`Git mode:        ${plan.gitMode}`);
  lines.push('');

  const grouped = new Map();
  for (const op of plan.operations) {
    if (!grouped.has(op.op)) grouped.set(op.op, []);
    grouped.get(op.op).push(op);
  }

  lines.push(`Operations (${plan.operations.length}):`);
  for (const [kind, ops] of grouped) {
    lines.push(`  ${kind} (${ops.length})`);
    for (const op of ops.slice(0, 8)) {
      // swap-dirs replaces several folders in one transaction; list each live folder it replaces.
      if (op.op === 'swap-dirs') for (const d of op.dirs) lines.push(`    ${d.to}`);
      else lines.push(`    ${op.to}`);
    }
    if (ops.length > 8) lines.push(`    … and ${ops.length - 8} more`);
  }

  if (plan.notes.length) {
    lines.push('');
    lines.push('Notes:');
    for (const n of plan.notes) lines.push(`  - ${n}`);
  }
  if (plan.warnings.length) {
    lines.push('');
    lines.push('Warnings:');
    for (const w of plan.warnings) lines.push(`  ! ${w}`);
  }

  return lines.join('\n');
}

module.exports = {
  buildPlan,
  renderPlan,
  inferTargetRoot,
  InitError,
  DEFAULT_TOOL_DIR,
  CONFIG_FILENAME,
  MANIFEST_FILENAME,
  TOOL_PAYLOAD_DIRS,
  DATA_DIRS,
  DATA_TEMPLATES,
  SKILL_NAMES,
  readExistingAutomation,
  _internals: { resolveMode, resolveSkills, buildConfig, assertPaths, planAutomationProject },
};
