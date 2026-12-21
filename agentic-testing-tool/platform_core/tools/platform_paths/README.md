# Platform Paths

The single place the platform's two roots are resolved. Every other tool depends on this module, so it depends on none of them.

## 1. Why two roots

The platform is installed **into** the repository it tests. That makes two distinct roots, and confusing them is the difference between "generated a test suite" and "committed into somebody else's repository":

| Root | What it is | Platform access |
|---|---|---|
| **Tool Root** | the `agentic-testing-tool/` folder — `platform_core/`, `platform_core_data/`, `workflows_and_pipelines/`, `platform.config.json` | read + write, unrestricted |
| **Target Root** | the host application's repository | read for **technical facts only**; write **only** inside the configured automation directory |

The full contract is [`pipeline.md` §13](../../../workflows_and_pipelines/pipeline/pipeline.md). This module is what makes it enforceable rather than aspirational.

Every process artifact — Project Context, discovery findings, test cases, execution results, reports, run history, knowledge base — lives under `dataRoot`, inside the Tool Root. The Target Project receives generated automation code and nothing else.

## 2. Usage

```js
const { resolveRoots, classifyPath, canRead, canWrite } = require('./paths');

const roots = resolveRoots();
roots.toolRoot;    // C:/work/my-app/agentic-testing-tool
roots.dataRoot;    // C:/work/my-app/agentic-testing-tool/platform_core_data
roots.targetRoot;  // C:/work/my-app
roots.mode;        // 'installed' | 'self-hosted'

canWrite('C:/work/my-app/tests/e2e/login.spec.ts', roots);  // true  — allowlisted
canWrite('C:/work/my-app/src/app.ts', roots);               // false — outside the allowlist
canRead('C:/work/my-app/.env', roots);                       // false — denylisted
```

From a pipeline stage or a shell:

```bash
node platform_core/tools/platform_paths/cli.js roots --json
node platform_core/tools/platform_paths/cli.js classify tests/e2e/login.spec.ts
node platform_core/tools/platform_paths/cli.js doctor
```

**An agent must never infer a root** from `process.cwd()`, from `__dirname`, or by searching for `.git` (`pipeline.md` §1.1). It calls `cli.js roots --json`.

## 3. Configuration

`platform.config.json`, at the Tool Root. It lives there rather than under `platform_core_data/` deliberately: data is replaced when the platform is retargeted, but this file is tool wiring and survives.

```json
{
  "$schema": "./platform_core/tools/platform_paths/platform.config.schema.json",
  "configVersion": 1,
  "mode": "installed",
  "targetRoot": "..",
  "dataRoot": "platform_core_data",
  "target": {
    "testDirs": { "e2e": "tests/e2e" },
    "automationRoot": "tests/e2e",
    "writeAllowlist": ["tests/e2e/**", "playwright.config.ts"],
    "readDenylist": [],
    "detectedStack": null
  },
  "git": { "mode": "tool-repo", "commitBaseline": true }
}
```

`platform.config.schema.json` documents every field. Notable semantics:

- **`targetRoot` is relative to this file's own directory**, so a tool folder can be moved without rewriting it. Usually `".."`.
- **`writeAllowlist` is fail-closed.** Empty or absent means the platform writes *nothing* to the Target Project, and Stage 4A generates inside `platform_core_data/` instead (the `automation-skill` §32.3 Option 1 behavior). Enabling target writes is an explicit act.
- **`readDenylist` is merged with, never replaces,** a non-overridable built-in list (`.env`, `.env.*`, `**/credentials*.json`, `**/secrets*`, `**/*.pem`, `**/*.key`, `**/.aws/**`, `**/id_rsa*`). Secrets reach the platform only through `platform_core_data/knowledge_base/credentials/credentials.json`.
- **`configVersion` mismatch is a hard error**, never a best-effort read — it names whether to upgrade the platform or migrate the config.

`platform.config.local.json` sits beside it, is gitignored, and shallow-merges over the base (one level deep for `target` and `git`). Use it for machine-specific overrides.

## Project configuration (optional, framework-neutral)

Read by `projectConfig.js` into `roots.project`; shown by `agentic-testing doctor`. Every key is optional and has **no platform default** — absent means "not declared" and the platform behaves as before. Invalid values are reported (`roots.project.problems`, `doctor` fails) and ignored; they never make the platform unresolvable.

| Key | Meaning |
|---|---|
| `automation.framework.{id,language,buildTool}` | The project's declared automation framework. Recorded configuration, **not** a claim that the platform integrates with it. Absent: the Framework Decision Gate asks. |
| `automation.framework.profile` | A generation profile the platform defines. Only `shaft-java-ui` (automation-skill §8) exists today. |
| `automation.framework.standards` | The project's standards file, relative to the data root (e.g. `knowledge_base/automation_framework.md`). |
| `automation.commands.test` | Default command to run the suite. A run's Automation Summary still wins for that run. |
| `automation.placement.{page,locator,test,testData,helper}` | Path templates for NEW automation files, relative to the Automation Root (tokens `{app}` `{App}` `{appArea}` `{module}` `{Module}` `{modulePath}` `{Name}` `{name}`; `null` = kind not used). Highest placement precedence, above a framework profile and the existing structure (`automation_lifecycle/placement.js`). Absent: profile, then existing structure, then the user. |
| `environments.<name>.description` | Environment **names** only. Addresses stay in run configuration; secrets stay in credentials/env. |
| `extensions` | Opt-in domain extensions, by name. The general core provides none: a listed name is reported as unknown and ignored. A distribution that ships an extension registers it in `projectConfig.js` (`KNOWN_EXTENSIONS`); its tools refuse with `EXTENSION_NOT_ENABLED` unless the project lists it. Absent: none. |

**Configuration layers.**

| Layer | Where | Git |
|---|---|---|
| Platform defaults | code — behavior only; no project value, no framework, no path default | platform |
| Project configuration | `platform.config.json`, `platform_core_data/knowledge_base/*` | tracked |
| Shared Automation Root identity | `platform_core_data/automation_identity.json` | tracked |
| Machine-local | `platform_core_data/.local/` (Automation Root path and adoption); `platform.config.local.json` for non-automation keys — an `automation` block there is **ignored and reported** (use `automation-root set-local`) | ignored |
| Secrets | `knowledge_base/credentials/credentials.json`, environment variables — never in configuration | ignored + read-denied |
| Runtime overrides | `AGENTIC_TESTING_*` variables, CLI flags; Headed/Headless and environment are asked per run | none |

## Automation Root (no default)

`automation.projectRoot` is optional and has **no default**. `resolveRoots()` returns `automationProjectRoot: null` and `automation.status: "unconfigured"` when it is missing; the platform keeps working, and every automation operation calls `requireAutomationRoot()`, which throws `AUTOMATION_ROOT_NOT_CONFIGURED`. Other codes: `AUTOMATION_ROOT_INVALID`, `AUTOMATION_ROOT_RELOCATION_UNCONFIRMED`, `AUTOMATION_ROOT_MISSING`, `AUTOMATION_ROOT_IDENTITY_INVALID`, `AUTOMATION_ROOT_NOT_ADOPTED`, `AUTOMATION_ROOT_IDENTITY_CHANGED`, `AUTOMATION_ROOT_IDENTITY_MISMATCH`, `AUTOMATION_ROOT_IDENTITY_NOT_ESTABLISHED`. `requireAutomationRoot({ intent })` takes `'write'` (default: generation, repair, target writes) or `'read'` (resolving, executing).

| `automation.status` | meaning | automation operations |
|---|---|---|
| `unconfigured` | nothing configured | refused |
| `invalid` | the path is unsafe (overlaps the Tool Root, data root or platform code; filesystem root; home) | refused (`AUTOMATION_ROOT_INVALID`); every other stage works |
| `unrecorded` | configured, no identity established yet | **read** allowed; **write** refused (`..._IDENTITY_NOT_ESTABLISHED`) until `automation-root establish` |
| `verified` | path equals the recorded / locally verified location | allowed |
| `verified-ephemeral` | (gate result only) CI: `AGENTIC_TESTING_AUTOMATION_ROOT_ID` equals the shared id **and** the project's evidence is moderate/strong with no contradiction | allowed for that process; nothing written; never an authorization |
| `unadopted` | shared identity present, not adopted on this machine/checkout | refused (`..._NOT_ADOPTED`): `automation-root adopt` |
| `identity-changed` | the team switched project (shared id differs from this machine's adopted id) | refused (`..._IDENTITY_CHANGED`): review, then `adopt` |
| `identity-mismatch` | `AGENTIC_TESTING_AUTOMATION_ROOT_ID` differs from the identity | refused (`..._IDENTITY_MISMATCH`) |
| `relocation-pending` | path differs from the recorded location (config edit, moved folder, env/`--root` override) | refused until confirmed |
| `missing` | the folder does not exist | refused |
| `identity-invalid` | an identity file is unreadable, has an unsupported `schemaVersion`, or the shared file contains an absolute path | refused |

The team's path lives only in `platform.config.json`. The identity has two models, chosen by which files exist (never by a setting):

| Model | Files | Notes |
|---|---|---|
| **shared** (schema 2, multi-developer) | `<dataRoot>/automation_identity.json`: **Git-tracked**, path-free (`automationRootId`, relative `configuredAs`, evidence: build manifest, normalized remotes, root commits, content digests; `evidenceHistory`; `previousIdentities`). `<dataRoot>/.local/automation_root.local.json`: **Git-ignored** (a nested `.gitignore` of `*`): this machine's verified path, optional `localProjectRoot`, local history; bound to the data root's real path | New installs (`init`, `set`, `establish`). Takes over only after explicit establishment/adoption |
| **legacy** (schema 1) | `<dataRoot>/automation_root.json` | Behaves exactly as before. Converted only by `adopt-legacy` (opt-in; keeps the `rootId`; the file is never modified, moved or deleted) |

Commands: `agentic-testing automation-root status|validate|set|establish|record|confirm|adopt|relocate|set-local|switch|refresh-evidence|adopt-legacy` (modules: `automationSetup.js` plan/apply, `automationSharedIdentity.js` state, `automationEvidence.js` assessment). Path precedence: argument, then `AGENTIC_TESTING_AUTOMATION_ROOT`, then this machine's `localProjectRoot`, then `automation.projectRoot`. Overrides are validated and identity-checked like the config value and never write identity state.

**Evidence supports a human decision; it never decides identity.** Explicit contradictions (a different build-manifest identity, disjoint remotes, disjoint root commits) refuse adoption/relocation until reviewed with `refresh-evidence --accept-contradiction <signal> --reason ... --approved-by ...` (same id, recorded in `evidenceHistory`): the recovery path for a git remote migration, a Maven/project rename or a repository restructuring. A different project uses `switch`. Weak evidence (nothing project-specific agrees) needs `--accept-weak-evidence`. Remotes and root commits are marked non-discriminating when the automation project shares its repository with the platform. Content drift is reported, never a refusal. Adoption is confirmed by the identity itself (`--confirm-root-id <id>` or typing it), never by a generic yes.

**Code, Tool/data root and Automation Root are independent.** Identity state is read and written only through the resolved data root, never the code location (`automationIdentity.CODE_ROOT`), and a root at or around the platform code location is refused even when the Tool Root is elsewhere (an isolated test, or a future plugin cache).

**Rollback** (documented, manual, never automatic). Keep a recoverable copy first: copy `platform_core_data/automation_identity.json` and `platform_core_data/.local/automation_root.local.json` to a backup folder outside the repository. Then a person, with approval, removes those two files. With a legacy `automation_root.json` still present the project returns to the legacy model unchanged (tested). The platform never deletes identity records.

## 4. Resolution precedence

Highest wins:

1. Explicit argument — `resolveRoots({ toolRoot, dataRoot, targetRoot })`
2. Environment — `AGENTIC_TESTING_TOOL_ROOT`, `_DATA_ROOT`, `_TARGET_ROOT`, `_GIT_MODE`, `_MODE`, `_CONFIG`
3. `platform.config.local.json`
4. `platform.config.json`
5. Built-in defaults — `dataRoot` = `platform_core_data`, `git.mode` = `tool-repo`

`mode` is the one exception: if config and environment **disagree**, that is a hard error rather than a precedence question. Silently picking a winner would decide whether the platform may write into somebody else's repository.

`roots.resolution` carries an ordered, human-readable trace of every decision — `cli.js doctor` prints it.

### How each root is found

- **Tool Root** — walk up from the caller's directory; the first directory containing `platform.config.json` or `platform_core/tools/platform_paths/paths.js` wins. If none is found, the error lists every directory searched.
- **Target Root** — **only ever config- or env-declared, never inferred at runtime.** Missing in installed mode is an error naming the fix (`node bin/agentic-testing.js init --target <project root>`, run from a clone of the platform repository). The walk-up heuristics that guess a target root live in `tools/init`, where a human confirms them; a stage that silently guessed could write into the wrong repository.

Guards: `targetRoot` must not equal the Tool Root (that's `mode: "self-hosted"`) and must not sit inside it — the target contains the tool, never the reverse. `dataRoot` must resolve inside the Tool Root.

## 5. Self-hosted mode

`mode: "self-hosted"` means `targetRoot === toolRoot`: the platform is testing its own repository. It is a degenerate case of installed mode, not a separate code path — the only difference is that the `targetRoot === toolRoot` assertion is permitted instead of rejected.

## 6. `classifyPath`

Answers *which root does this path belong to, and may we write it*:

```js
classifyPath('/work/my-app/tests/e2e/a.spec.ts', roots);
// { root: 'target', relative: 'tests/e2e/a.spec.ts', writable: true,
//   reason: 'inside the Target Project write allowlist (pipeline.md §13.3)' }
```

`root` is one of `'data'`, `'tool'`, `'target'`, `'outside'`. **Check order matters**: the Tool Root normally sits *inside* the Target Project, so a path under the tool folder classifies as `data`/`tool` even though it is also under `targetRoot`.

Glob matching supports `**`, `*` and `?`, and a bare directory pattern covers its descendants (`tests/e2e` matches `tests/e2e/a/b.ts`). It is deliberately dependency-free — this module must not pull in a glob library that every consumer then inherits.

## 7. Files

| File | Purpose |
|---|---|
| `paths.js` | the resolver — `resolveRoots`, `classifyPath`, `canRead`, `canWrite`, `assertValidInstall`, `findToolRoot`, `clearCache`, plus `ConfigError` and the `MARKERS` / `CONFIG_FILENAME` / `LOCAL_CONFIG_FILENAME` / `SUPPORTED_CONFIG_VERSION` / `DEFAULT_DATA_DIRNAME` / `BUILTIN_READ_DENYLIST` / `GIT_MODES` / `ENV_KEYS` constants |
| `cli.js` | `roots` · `classify <path>` · `doctor` |
| `platform.config.schema.json` | the configuration contract |
| `__tests__/paths.test.js` | precedence, guards, classification, denylist, glob semantics |
| `__tests__/pathConvention.test.js` | path-convention enforcement across the repo |

## 8. Related

- [`../../../workflows_and_pipelines/pipeline/pipeline.md` §13](../../../workflows_and_pipelines/pipeline/pipeline.md) — the two-root contract this module enforces.
- [`../../../docs/USER_GUIDE.md` §2](../../../docs/USER_GUIDE.md#2-what-install-changes) — the same contract from the operator's side: what `init` writes into a host repository, and [§11](../../../docs/USER_GUIDE.md#11-troubleshooting) for the symptoms each guard produces when it fires.
