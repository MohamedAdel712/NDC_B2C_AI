# version_manager

Version core library (Phase 1) and version store, activation and pinned manager (Phase 5) of the versioned
packaging plan
([IMPLEMENTATION-PLAN.md](../../../docs/packaging-version-management/IMPLEMENTATION-PLAN.md),
design in [ARCHITECTURE.md](../../../docs/packaging-version-management/ARCHITECTURE.md) §3–§4, §9.3).
No runtime dependency. User-visible entry points: `version`, `list`, `available`, `update`, `rollback`, `prune`, `init --from`/`--release`, the launcher, `doctor --repair [--from <tgz>]`.

| Module | Purpose |
|---|---|
| `semver.js` | Parse and compare `MAJOR.MINOR.PATCH[-PRERELEASE]` (SemVer §11 ordering); ranges with `>=`, `>`, `<=`, `<`, `=` joined by spaces (AND). Build metadata is refused. |
| `pathRules.js` | Payload path rules: no absolute, `..`, backslash, `:`, control characters, trailing dot or space, Windows reserved names; case collisions. Used at build time and after extraction. |
| `payloadManifest.js` | `PAYLOAD-MANIFEST.json` (`agentic-testing-payload/1`): build from a folder and a file list; verify a folder against it (missing, extra, changed). Bytes are hashed as-is. |
| `releaseMetadata.js` | `release.json` (`agentic-testing-release/1`) build and validation with specific errors; `SHA256SUMS` write and strict parse. |
| `store.js` | The version store `.versions/<v>/` (package, `release.json`, `.verified`): add from the three release files, re-verify, list, remove (protected versions never). |
| `markers.js` | Active version from both live `.platform-version.json` markers; disagreement blocks version commands. |
| `compatibility.js` | Node range, `upgradeFrom`, MAJOR gate, data schemas on disk vs the release. |
| `state.js` | `.version-state.json`: history and previous version (never the active version). |
| `activate.js` | `--from <tgz>`: store, verify, check; the swap is Phase 4's transaction (`init/txn`). |
| `manager.js` | This code's manager contract, the pin `.versions/manager.json`, adoption (launcher then pin, forward only), release checks R0–R6. |
| `launcher.js` | Source of the launcher stub `agentic-testing-tool/agentic-testing.js` (contract 1; writes nothing). |
| `source.js` | GitHub Releases through `gh` (list, newest, download of the three release files), with the §5.4 preflight messages. |
| `info.js` | Read-only views: active version, pin, previous, history, drift of live files from the active release. |
| `contracts-history.json` | Every published release's manager contract, append-only (empty until the first manager release). |
| `extract.js` | Safe extraction of a verified tarball into `.versions/<version>/package/` with npm's extractor (§9.3.3 flags, isolated config, no scripts, no network), then independent validation. No tar reader. |

## Extraction rules (summary)

1. The tarball's SHA-256 must match every published value before npm sees it.
2. `.versions/.incoming/*` (leftovers of an interrupted extraction) is deleted first.
3. npm runs as `node <npm-cli.js> install <tgz>` (argument array, no shell, cwd outside the tool folder)
   with `--ignore-scripts --offline --no-update-notifier --no-bin-links`, an isolated cache, empty
   user/global config, an unreachable registry, and no `npm_config_*` environment overrides.
4. Any `warn tar` / `TAR_ENTRY` output fails, even with exit 0.
5. The result must equal `PAYLOAD-MANIFEST.json` exactly: no link, no hard link, no extra or missing file,
   every hash equal, every path valid.
6. One rename into `.versions/<version>/package/`; an existing version is never overwritten.

## Verification status

Tested on Windows 11 (NTFS), Node 26.13.1 with npm 11.20.0 only. The plan's matrix (npm 9, 10, 11 on Linux
CI and Windows) is **not yet run**; see `__tests__/extract.test.js`.
