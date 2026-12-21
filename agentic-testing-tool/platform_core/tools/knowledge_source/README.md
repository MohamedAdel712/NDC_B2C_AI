# `knowledge_source/` — External Knowledge Sources

Read-only access to documentation that lives in another Git repository, for any project.

A project registers a source, a named human approves it, and the tool then returns **cited, short,
untrusted excerpts** from it. It is supporting context only. It is never a requirement, never an expected
result, and never proof that something is implemented or deployed
([`pipeline.md`](../../../workflows_and_pipelines/pipeline/pipeline.md) §6 Rule 9 (ii)).

This folder holds no project name, repository address, path or term. Everything specific to a project is
configuration in that project's data root.

## The three layers

| Layer | Where | Holds |
|---|---|---|
| Knowledge Engine | this folder | Git access, cache, Markdown index, search, evidence, freshness |
| Project configuration | `<data root>/knowledge_base/knowledge_sources.json` | Source definitions and their approvals. Written only through this CLI |
| Cache | the user cache folder, outside the repository | Approved documents and their index. Never a Git repository |

## The model

`Source → Document → Section`, plus `Identifier`, `Entity` and `Evidence`.

- A **Section** is the text under one Markdown heading, with its line range and hash.
- An **Identifier** is a string that a configured pattern found (an endpoint, an error code, a ticket number).
- An **Entity** is a name the definition's aliases tag a section with, and can map to a project module or feature.
- A **Knowledge Item** is one section returned to a caller, with its evidence.

## Commands

```bash
node platform_core/tools/knowledge_source/cli.js register        --file <definition.json> --by "<name>"
node platform_core/tools/knowledge_source/cli.js approve         --source <id> --approved-by "<name>" --reason "..."
node platform_core/tools/knowledge_source/cli.js list
node platform_core/tools/knowledge_source/cli.js validate-access --source <id>
node platform_core/tools/knowledge_source/cli.js sync            --source <id> [--force]
node platform_core/tools/knowledge_source/cli.js sync-all        [--run <run folder>] [--force]     # diagnostic; Stage 1 does this automatically
node platform_core/tools/knowledge_source/cli.js capabilities    --source <id>
node platform_core/tools/knowledge_source/cli.js freshness       --source <id> [--remote]
node platform_core/tools/knowledge_source/cli.js search          --source <id> <terms...> [--path <glob>] [--entity <name>]
                                                                 [--identifier-kind <kind>] [--role <role>] [--kind authored|generated] [--top <n>] [--evidence section|unit]
node platform_core/tools/knowledge_source/cli.js context         --source <id> [--module <m>] [--feature <f>] [--identifier <id>] [<terms...>] [--evidence section|unit]
node platform_core/tools/knowledge_source/cli.js read            --source <id> --path <document path> --lines <n | n-m> [--max-lines <n>] [--max-chars <n>]
# search and context also take:  [--units-per-section <1-5>]  [--run <run folder>]   (read takes --run too)
node platform_core/tools/knowledge_source/cli.js unregister      --source <id> --by "<name>" --reason "..."
```

Exit codes: `0` ok · `1` error or refusal · `2` unavailable, not current, or unsupported.
Read commands print JSON.

`compare`, `relationships` and `impact-candidates` are part of the interface but are **not implemented**.
They exit `2` with `CAPABILITY_UNSUPPORTED`. Nothing is inferred in their place.

## A source definition

Only `id`, `repoUrl`, `branch` and `include` are required.

```json
{
  "id": "team-handbook",
  "type": "git-markdown",
  "repoUrl": "https://example.invalid/org/handbook",
  "branch": "main",
  "include": ["docs/**/*.md"],
  "exclude": ["docs/private/**"],
  "scopes": { "modules": ["*"] },
  "identifierPatterns": [{ "kind": "endpoint", "regex": "/api/[A-Za-z0-9/_-]+", "confidence": "high" }],
  "aliases": [{ "entity": "checkout", "terms": ["Checkout", "basket"], "maps": ["module:orders"] }],
  "documentRoles": [{ "role": "scenario-catalog", "paths": ["docs/qa/**"] }],
  "markers": { "inferred": ["[unverified]"], "generated": ["AUTO-GENERATED"] },
  "metadataFiles": [
    { "capability": "source-commits", "path": "meta/versions.json", "type": "json-map" },
    { "capability": "drift-list", "path": "meta/recheck.md", "type": "markdown-table", "keyColumn": "Page" }
  ],
  "policy": { "sync": "manual", "warnAfterDays": 10, "staleAfterDays": 21, "maxExcerptChars": 300, "maxCacheMb": 200 }
}
```

| Key | Meaning |
|---|---|
| `include` / `exclude` | Globs inside the repository. Only `.md` and `.markdown` files are stored. `exclude` always wins |
| `scopes.modules` | Which project modules may ask this source for context. `*` means all |
| `identifierPatterns` | Regular expressions that find identifiers in section text |
| `aliases` | Words that tag a section with an entity. `maps` links the entity to `module:<name>`, `feature:<name>` or `component:<name>` |
| `documentRoles` | Names for groups of documents. The role `scenario-catalog` marks documented test cases, returned only as unverified suggestions |
| `markers.inferred` | Text the source uses for unverified statements. A section holding one is classified `Assumption` |
| `markers.generated` | Text in a document's first lines that marks it as generated |
| `metadataFiles` | Optional files the source maintains about itself (see Capabilities) |
| `policy` | Age limits, the excerpt length (0–1000, default 300) and the cache size limit in MB (1–2048, default 200) |

Mappings are declarative. A definition cannot carry code.

## Approval

1. `register` records a definition as **proposed**. Nothing can be read yet.
2. `approve` records who approved it, when, why, and the sha256 of the definition.
3. Any later change to the definition — a wider `include`, a removed `exclude`, a new URL — changes that
   sha256. The approval becomes **stale** and every operation is refused until a human approves again.
4. A cache built from an earlier definition is also refused until `sync` runs again.

## Capabilities

`capabilities --source <id>` lists what a source supports. A capability that is not `supported` is never
guessed; results simply do not carry that information.

| Capability | Needs | Gives |
|---|---|---|
| `identifiers`, `entities`, `document-roles`, `unverified-markers` | The matching keys in the definition | Tags on sections, usable as search filters |
| `scenario-suggestions` | A `scenario-catalog` role | Unverified scenario suggestions in `context` |
| `source-commits` | A `json-map` file: `{ "<component>": "<version or commit>" }` | The source-code versions the documentation claims to describe |
| `drift-list` | A `markdown-table` file with a column of document links or paths | Documents the source itself flagged for re-check |

A source with none of these still supports `search`, `context` and `freshness`.

## What a Knowledge Item carries

Source id, repository, branch, knowledge commit and its date · document path, title, kind, roles, declared
date and references, hash · section heading, line range, hash · a citation
(`<source>:<path>:<lines>@<commit>`) · identifiers and entities · the excerpt, or why it was withheld ·
classification · confidence with its reason · freshness · retrieval time.

**Classification.** The tool sets only `Documented` or `Assumption`. `Verified` and `Deployed` can be set
only by platform evidence — an approved Finding or an execution result — never by this tool.

**Freshness.** `current`, `aging`, `flagged-for-recheck`, `stale` or `unknown`. It describes the knowledge
repository only. A recent synchronization is not evidence that a document matches the current source code or
any environment.

Freshness is kept at two levels. The **repository** level is the date of the knowledge repository's last commit.
The **document** level is the latest date the document states in its own first lines, used only when it is a real
date no later than that commit. An item's status is the worse of the two, so a recent commit never makes an old
page current. A document with no usable date is `document-date-unknown`, never `current` — nothing is guessed.
`freshness --source <id>` also counts documents by their own status.

## Security

| Risk | Control |
|---|---|
| Writing to the source | Only `ls-remote`, `clone`, `sparse-checkout`, `checkout`, `log` and `ls-files` can run |
| Code running from the source | Hooks, templates, submodules, large-file downloads and prompts are switched off |
| Credentials | Git authentication comes from the machine. A URL with a user name or token is refused. URLs are redacted in output. The cache holds no Git repository |
| Files outside the approval | A sparse checkout fetches only approved paths; every file is checked again before it is stored. Links and submodules are skipped by Git's own file mode |
| Path traversal | `..`, absolute paths, back-slashes and `.git` are refused in definitions, ids and reads |
| Cache location | Default: the user cache folder. `AGENTIC_TESTING_KNOWLEDGE_CACHE` may override it. It must be absolute, must not be a broad or system folder, and must be outside every platform root |
| Cache redirection | A cache folder that is a link is refused |
| Cache size | A source that exceeds `policy.maxCacheMb` stores nothing; the previous cache stays |
| One project reading another's knowledge | The registry is in the project's data root; the cache folder is keyed by project; a cache from another project is refused. The CLI has no option to choose another project |
| Secrets in documents | Every excerpt is scanned. On a hit the excerpt is withheld and only the citation is returned |
| Instructions inside documents | Output is marked as untrusted reference data. The tool never executes or follows source text |
| Full copies in platform artifacts | The index stores no text; an item carries at most `maxExcerptChars` characters |

## Evidence units (`--evidence unit`)

By default an item is classified as a whole section: one unverified marker anywhere makes the whole section an
`Assumption`. With `--evidence unit` (on `search` and `context`), an item is narrowed to the **evidence unit** that
holds the best-matching body line — a paragraph, a list item (with its continuation lines), a table row, a code
block or a quote — and classified on its own:

| The unit… | Classification |
|---|---|
| carries an unverified marker | `Assumption` |
| sits under a marked heading, a marked introducing sentence, a marked table header or a marked parent list item | `Assumption` |
| is a code block, quote or comment in a section that holds a marker anywhere | `Assumption` |
| opens by referring back ("This…", "Also…", even inside `**…**`) to a marked unit right before it | `Assumption` |
| is in a section with no marker at all | `Documented`, exactly as in section mode |
| anything else | `Documented` — documented, never verified |

The item then carries `citation` and the excerpt **of the unit**, `sectionCitation` of the whole section, and
`evidence: { scope, sectionClassification, unit }`. In section mode `evidence.unit` is still reported, but
`classification`, `citation` and the excerpt are the section's, as before. When the match is only in the heading,
no unit can be chosen and the item stays section-scoped. A unit excerpt is withheld when the unit **or either
neighbouring unit** holds sensitive content. Units are computed from the cached text at query time, so no index
change, cache migration or re-approval is needed. Neither mode ever sets `Verified` or `Deployed`.

## Several units per section (`--units-per-section <n>`)

A search returns **one** evidence unit per section: the best-matching line. A section that is a large table or list
therefore shows one row per query, however many of its rows are relevant. `--units-per-section <n>` (1–5, on `search`
and `context`, and only with `--evidence unit`) returns up to `n` **distinct** units from each section:

- the section's lines that hold a query term, best first (most distinct terms, then earlier line), one per unit — two
  lines of one paragraph are one unit, and a heading or blank line is never a unit;
- sections keep exactly the order they have for one unit; their units follow in rank order, each marked
  `match.unit: { rank, of }`;
- each unit has its own citation, classification and excerpt, so a marked row stays an `Assumption` while its
  neighbours stay `Documented`, and a unit holding or beside sensitive text is withheld as before;
- output is bounded: at most `--top` × `n` items, and `n` never exceeds 5.

The default is 1 and then nothing changes: no field is added and the response is identical to what the same command
returned before the option existed. `n` above 1 without `--evidence unit` is refused rather than ignored.

## Bounded evidence read (`read`)

`read` returns the exact lines behind a citation, so a caller can check a statement without opening the cache folder.

```bash
node platform_core/tools/knowledge_source/cli.js read --source <id> --path docs/guide.md --lines 34
```

| Rule | Behaviour |
|---|---|
| Where it reads | Only a document the index holds, from the approved source's **existing local cache**. It never syncs, never contacts the remote and never writes |
| `--path` | A plain source-relative path with `/`. Absolute paths, drive letters, UNC paths, backslashes, NUL and any empty, `.` or `..` segment are refused (`PATH_NOT_ALLOWED`). A path the index does not hold — a metadata file, an excluded folder, anything else on disk — is `DOCUMENT_NOT_CACHED`, and the refusal never echoes the path |
| Links | The cache refuses a link, and any path that resolves outside `docs/` (`PATH_NOT_ALLOWED`) |
| Integrity | The document must still match the hash its index recorded; a cache edited by hand is refused (`CACHE_TAMPERED`) and left as it is |
| `--lines` | `n` or `n-m`, counted as the index counts (a final newline is not a line). Invalid, reversed or past-the-end ranges are `INVALID_RANGE` |
| Limits | At most 60 lines and 4,000 characters by default; `--max-lines` and `--max-chars` may lower them, never raise them above 200 and 8,000. A range wider than the line limit is refused, never silently cut. At the character limit the text is cut at a whole line, so the returned `citation` still names exactly the lines returned (a single over-long line is cut and marked `truncated`) |
| Sensitive content | The text **and a margin of surrounding lines** go through the same scan an excerpt does. A hit returns `text: null` and `textWithheld` (kinds only) with the reference, so reading a neighbouring line is no way round the scan |
| What it carries | `citation` (`source:path:start-end@commit12`), the source commit, `classification` (the most conservative of the units the range touches, with each unit listed), `confidence`, `freshness`, the limits applied and the untrusted-data notice. It never sets `Verified` or `Deployed` |

A missing or stale-definition cache is `CACHE_MISSING` / `CACHE_STALE_DEFINITION` (exit 2). A source that is only old is
still read and labelled by its freshness.

## Retrieval telemetry (`--run`)

`search`, `context` and `read` write nothing unless a run is named. With `--run <run folder>` the command appends one
`TOOL_STARTED` and one `TOOL_COMPLETED` (or `TOOL_FAILED` with the error code) to that run's
`ObservabilityEvents.jsonl`, through the observability recorder, as tool `knowledge_source.search`, `.context` or `.read`.
The event carries a result count and references (source id, commit, a read's citation and whether its text was
withheld) and **never** document text, an excerpt or the search terms. The run must be an existing folder of this
project. A recording problem is reported on stderr and never changes the result or the exit code. Queries and
evidence expansions can then be counted from the run's metrics. Use a dedicated evaluation run, not a delivery run.

## Automatic synchronization and run-scoped snapshots

You do not have to run `sync`. When a run's Project Context starts (`run_manager state start 1`), the platform checks every
**approved** source once for that run (`autoSync.js`). The only manual steps are the human ones: `register` and `approve`.
Definitions, approvals and fingerprints are untouched (`policy.sync` stays `"manual"`: it describes the definition; the lifecycle
needs no change to it). The origin is only read.

| Status | Meaning | Usable |
|---|---|---|
| `initialized` | there was no cache; it was downloaded | yes |
| `updated` | the origin's revision changed; the new version was downloaded | yes |
| `current` | checked; the origin's revision equals the cache; nothing downloaded | yes |
| `stale-fallback` | the check failed and an intact older version exists: used, **potentially outdated** | yes, labelled |
| `unavailable` | the check failed and no valid version exists | no |
| `skipped-not-approved` · `skipped-approval-stale` | never synchronized | no |
| `unsupported-type` | no provider for the source type | no |

Source types come from providers (`providers.js`); today only `git-markdown` exists, and change detection for it is the branch
head commit id (`git ls-remote`) against the cached commit. A new type is one provider entry (its remote revision and its fetch);
the versioning, pinning, retention and approval check name no type.

**Layout.** `<cache>/<project>/<source>/versions/<commit>__<fingerprint12>/` holds each complete version; `current.json` points at
the one unpinned readers use and is replaced atomically **after** the new version is complete, so a failure at any step leaves it
where it was. A cache written before versions existed is read in place, is never moved, rewritten or deleted, and is copied into
`versions/` only when a run pinned to it needs a stable folder after the first update. One sync of a source runs at a time.

**Run pin.** `<run>/metadata/knowledge_sync.json` records, per source, the status, commit, definition fingerprint and version the run
selected, plus every earlier pin (`history`) and an event log. `search`, `context`, `read`, `freshness` and `capabilities` with
`--run` read exactly that version; results carry `snapshot: {pinned, run, versionId}`. If the version is gone the read fails with
`SNAPSHOT_PIN_UNAVAILABLE` (exit `2`) — it never switches to a newer one. A run with no record, or no entry for the source, gets
`RUN_SYNC_MISSING`. A run that has not started Stage 1 has its record created by its first run-scoped read. A run whose Stage 1 had
already started before this existed (or that is outside the run state model) keeps its old, unpinned behaviour and is never migrated.
Without `--run` a read uses the current version and says `pinned: false`.

**Resume, retry, reopen.** Resume, retry and a plain reopen keep the pin (only a source recorded `unavailable` is attempted again). A
named human may run `state reopen 1 --by "<name>" --reason "..." --refresh-knowledge`: the sources are checked again, a newer
snapshot may be selected, the superseded pin is kept in `history`, and a refresh that fails keeps the existing pin. Approved Project
Contexts are never edited; review what a newer snapshot affects (an advisory impact analysis is planned for a later phase), then refresh as usual.

**Approval check.** Submitting Stage 1 (`state request-approval 1`) is refused (`KNOWLEDGE_NOT_READY`) when an approved source has no
decision in the record, a recorded snapshot is missing, damaged, built from another definition or no longer approved, or the Project
Context's `#### Sync status` table is missing or disagrees with the record. `stale-fallback`, `unavailable` and skipped sources pass
under the existing policy, visibly: the warnings are shown to the reviewer and kept on the stage.

**Retrieval check** *(added 2026-11-17, `retrievalEvidence.js`, part of the same approval check)*. Synchronization alone is not
retrieval. For a Stage 1 that **started** with enforcement (its stage record carries `knowledgeSync.retrieval: 1`; an earlier stage is
never held to it, and no existing run is modified), `state request-approval 1` is also refused (`KNOWLEDGE_NOT_READY`) unless, for every
module's Project Context and every source that left the run a usable snapshot (`current`, `updated`, `initialized`, `stale-fallback`):

- there is at least one **completed** `context` query that named this run, used its pinned snapshot, carried `--module <that module>`
  and `--evidence unit` — zero results is a successful retrieval;
- the Retrieval record's `#### Queries` table matches the calls the platform recorded for that module and source: the same number of
  `context`, `search` and `read` rows, in order, with the same outcome (`OK`, or the failure code of a failed call), the same item
  count and — for a search — the same terms (compared by `termsSha256`);
- every `read` passed `--max-lines 20` or less, and Rule 15's hard ceilings (40 context/search calls, 20 reads per module) hold.

A call counts only if it used the run's pinned snapshot and the version the run pins **now**; a call without `--run`, on an earlier pin
(before a `--refresh-knowledge`), without `--evidence unit` (search, context) or without `--max-lines` (read) is not evidence. A source
that is `unavailable`, skipped, unsupported or not approved for the module requires nothing (the existing policy); a failed query with an
unavailable-source code is recorded and only warns. Not verified (it stays a skill instruction, reviewed at the approval gate): that the
right questions were asked, gap-search coverage, the 12-item cap, the discard record, or the wording of Supporting Knowledge. Knowledge is
still supporting evidence only; the PRD governs.

**What the telemetry carries.** With `--run`, each `search`, `context` and `read` span records `sourceId`, `module` (`--module`; on
`search` and `read` it only labels the call and filters nothing), `snapshotMode` (`pinned` or `unpinned`), `versionId`, `evidence`,
`termsSha256` (a hash of the normalized terms; the terms themselves are never stored) and, for a read, `maxLines`. Without `--run`
nothing is recorded and nothing changes.

**Retention.** After a pin is recorded, an old version is removed only if it is not current, not one of the newest three, not pinned
(now or ever) by any run of the project whatever its status, not cited by any Markdown artifact (a short commit prefix protects every
version it matches), and the search itself was complete. Anything doubtful is kept and the reason is reported. Text-free snapshots
have their own retention.

`sync-all` is a diagnostic: it runs the same approval, fingerprint and safety checks. Without `--run` it just synchronizes every
approved source; with `--run` it records the run's pin (and refuses a legacy run). No stage runs it.

## Snapshots and comparison

Every `sync` takes a **text-free snapshot** of the synchronized version (`snapshot` takes one on its own). It keeps, per
section and evidence unit, the line range, a content hash, the unverified flag, identifiers and entities — never
document text — together with the commit and the approved definition fingerprint (format `knowledge-snapshot/2`; an
older-format snapshot is listed as outdated and never compared). The newest 10 are kept, within `policy.maxCacheMb`;
the newest earlier snapshot under the current definition is never removed, and a snapshot that cannot fit is not stored.

A change is judged on its **changed text only**: identifier-based categories use the identifiers of the changed units,
and `entities` are the entities those units name (the old side for deleted text, which the snapshot still describes);
the whole section's entities are context only (`sectionEntities`). Each change carries `documentKind`: `generated` or
`authored` as the definition's generated markers decide, `unknown` when none is configured. Nothing is suppressed: a
regeneration that changes only a stamp is still reported, as `documentation-only` with no entity.

`compare --source <id> [--from <commit>] [--to <commit>]` reports sections and units added, modified, removed and moved,
identifier and unverified-marker changes, and a category per change: from the definition's `impactCategories`
(`api-contract`, `business-rule`, `integration`, `historical`, by role, identifier kind or path), plus `assumption`
(a marker changed) and `documentation-only`. Every change says `deployment: unknown — documentation change only`.
Only snapshots taken under the **currently approved** definition are compared (`SNAPSHOT_FINGERPRINT_MISMATCH`);
with no earlier one the answer is `NO_BASELINE` (exit 2). `history` lists what is held. A definition with no
`impactCategories` keeps the fingerprint it had before the key existed. Mapping changes onto a project is the job of the later knowledge-impact analysis in `run_manager`.

## Ranking and excerpts

- An exact identifier match is the strongest signal. Repeats of it inside the text add nothing, so a long list that
  names an endpoint fifty times does not outrank a focused page that names it once.
- Every other signal is reduced for a section longer than 120 lines (down to one fifth for very long lists) and
  slightly for a document the source marks as generated.
- Ties go to hand-written documents, then to the shorter section, then to path and line — the order is the same
  every time.
- `context` treats an alias's terms as alternative names for one thing, boosts sections tagged with the entity, and
  weighs a document's title and headings most, so a page *about* the entity outranks a page that only mentions it.
- An excerpt is centred on the first matched term when the section is longer than the limit, the ellipses count
  towards the limit, and the text scanned for secrets is wider than the excerpt on both sides.
- `sync` checks the remote head first and downloads nothing when it equals the cached commit, the cache is intact
  and the approved definition is unchanged. `--force` downloads anyway.
- A path the definition excludes is never named in any result or error, including the drift list: flagged pages
  outside the approval are counted (`flaggedOutsideApprovedScope`), not named.

## Limits of this version

- Markdown only. Other file types are not stored.
- Keyword and metadata search. No semantic search.
- The whole synchronization is a fresh, shallow download; per-document history is not available.
- `relationships` and `impact-candidates` are not implemented.
- Changes are judged per evidence unit: an unchanged identifier inside a unit that did change still counts.
- No pipeline stage calls this tool yet. It answers a human's request.

## Related

- [`../../prerequisites/PREREQ-GIT-REMOTE.md`](../../prerequisites/PREREQ-GIT-REMOTE.md) — what the tool needs from the machine.
- [`../run_manager/repairGovernance.js`](../run_manager/repairGovernance.js) — the secret scanner it reuses.
- [`../run_manager/atomicFile.js`](../run_manager/atomicFile.js) — the atomic, locked registry writes it reuses.
