> **Position:** A routing rule that runs **before** Stage 1, not a pipeline stage. It does not add a
> stage, does not add a Skill, and does not change the two-pipeline, eight-stage architecture defined
> in [`pipeline.md`](pipeline.md). It decides *what shape of scope* a supplied User Story becomes, so
> that Stage 1 has an answer to work from instead of an inference.
> **Relationship to Run Scope:** [`run_scope.md`](run_scope.md) §3 already defines `Feature` and
> `User Story` as Run Scope Types. This document adds the *routing question* that resolves which one
> applies, and the *structure* each answer produces.
> **Status:** Current. Authored 2026-08-17 on user mandate.
> **Preceded by:** §12 *New Project onboarding* — for a project that has no Project Context yet.

# 1. Concept Name

**New User Story Intake Routing**

# 2. Purpose

When a User Story arrives, two things must be decided before anything is written: **is it a standalone
Feature or part of a module's CRUD scope**, and **does the scope already exist**. Both are human
decisions. Neither is inferable from a story's title.

Before this rule existed, both were answered implicitly — by whoever read the story first, differently
each time, with no record of the choice. The failure that produces is not dramatic; it is quiet. A
Feature gets absorbed into a module's CRUD suite and stops being separately trackable, or a CRUD area
gets its own folder and the entity's coverage fragments across five places that no longer add up.

**The rule is therefore: ask, then confirm, then create.** Nothing — no run, no module, no Feature, no
pointer, no Project Context — is created before both answers are in and the proposed structure has been
confirmed.

## 2.1 What this does NOT do

- **It does not classify.** The tool reports what exists and what looks similar; the human decides.
- **It does not authorize.** Scope says what a run covers, never what it may do to it — that stays
  Execution Safety's job (`pipeline.md` §14), exactly as `run_scope.md` §10 already states.
- **It does not create a module to hold a work item.** Modules partition the application, not the
  backlog (`module_architecture.md` §6.4). A Feature is a *child of* a module, never a peer.

# 3. The routing question

## 3.0 Trigger

Any supplied User Story: pasted text, a Markdown file, a work-item reference, or a description in
prose. If a message contains something a reasonable reader would call a User Story, this rule fires.

**Ask first. Do not create a module, a run, a Feature, or a Project Context before it is answered.**

> Is this User Story for a standalone Feature or part of a module CRUD scope?
>
> 1. `Feature`
> 2. `CRUD`

**Never infer the answer from the story title alone.** "Bulk Export Customers" reads like a Feature and
may be an Update-Customer acceptance criterion; "[Admin] Update Customer" reads like CRUD and may be a
standalone capability. The title is evidence of nothing.

## 3.1 If the answer is `Feature`

1. **Collect the complete User Story and its Acceptance Criteria** if not already supplied.
2. **Scope is fixed as:**
   ```text
   Run Scope Type: Feature
   Run Type:       User Story
   ```
   **The Feature defines the scope.** It is never automatically widened into the parent module's full
   CRUD scope — that would silently commit the run to work nobody asked for.
3. **Identify the parent module** — the business area the capability belongs to. This is confirmed with
   the human, not assumed.
4. **Run the existing-scope inspection** (§5).
5. **Propose the structure** (§6) and **wait for confirmation.**

### 3.1.1 Parent module already exists

The Feature is registered **inside that module**:

```text
platform_core_data/modules/<module-name>/features/<feature-name>/
```

**No duplicate parent module is created.** Feature artifacts — context, discovery, findings, test
design, automation mapping, and feature-specific documentation — stay traceable to that Feature.

### 3.1.2 Parent module does not exist

**The module is created first, then the Feature inside it.** These are two approvals, not one:

```text
platform_core_data/modules/<module-name>/
└── features/
    └── <feature-name>/
```

The parent module represents the **business area**. The Feature folder represents the **specific
capability** the supplied story covers.

A Feature never brings its own parent into existence as a side effect. `featureRegistry.proposeFeature()`
refuses a nonexistent module and says so, rather than helpfully creating one.

## 3.2 If the answer is `CRUD`

1. **Ask what the supplied scope contains:**

   > Does this scope contain one User Story only, or multiple CRUD User Stories?
   >
   > 1. One User Story only
   > 2. Multiple CRUD User Stories

2. **If multiple, ask which areas are included:**

   > Which CRUD areas are included?
   >
   > - Add/Create
   > - Update
   > - Search
   > - Actions — Approve
   > - Actions — Reject

   **Never assume every CRUD area exists because one was supplied.** A module with only Add and Update
   stories has only Add and Update in scope, and the absent areas are recorded as not-covered rather
   than quietly designed for.

3. **Request the User Story and Acceptance Criteria for every selected area** not already provided.
4. **Run the existing-scope inspection** (§5), **propose** (§6), **wait for confirmation.**

# 4. CRUD consolidation

CRUD User Stories for the same business entity are **one consolidated module capability** —
for example, one `store` module holding Create, Update and Search Store.

```text
platform_core_data/modules/<module-name>/
```

- The Project Context **accounts for every supplied CRUD area** and keeps traceability to each
  individual User Story.
- **No separate Feature folder per CRUD area.** Add, Update, Search, Approve and Reject for one entity
  are parts of one module, not five things.
- Artifacts may still be **separated by lifecycle area inside** the module where that helps — separate
  discovery snapshots per screen, for instance — but they remain parts of the consolidated module.

## 4.1 The boundary — a Feature supplied alongside CRUD

**This is the rule most likely to be got wrong, so it is stated as a discriminator rather than a
principle.**

| Situation | Result |
|---|---|
| The capability is **explicitly included as part of the module's CRUD requirements** | It stays **inside the consolidated module scope**. **No Feature folder** — however feature-shaped the capability sounds. |
| The human presents the capability as an **independent Feature / User Story**, not as part of the entity's CRUD package | It gets a **dedicated Feature folder**. |

**"Could be described as a feature" is not the test.** Almost any capability could. The test is **how it
was supplied**: as part of a CRUD package, or on its own.

**If the classification is unclear, ask. Never decide silently.** An ambiguous case resolved by guessing
is exactly the failure this document exists to prevent, and asking costs one question.

# 5. Existing-scope inspection

**Runs before anything is created, every time.** One command:

```bash
node platform_core/tools/module_manager/cli.js inspect-scope \
  --user-story "US-1001" --name "Update Customer" [--json]
```

It reports, in one call:

| Inspected | Why |
|---|---|
| Registered modules | A parent may already exist — or the whole scope may. |
| Registered Features | The capability may already be tracked under another module. |
| User Story mappings | Each Feature records its `sourceUserStory`. |
| Module and Feature contexts | Whether Stage 1 has already run for this scope. |
| Current stage states | Both module CRUD stages and each Feature's own stages. |
| Previous and active runs | Whether a run already covered it. |

**Exit codes:** `0` nothing similar · `2` overlap candidates to ask about · `1` error. Overlap is
signalled distinctly from success *and* from failure, so a caller can branch without parsing prose.

## 5.1 Overlap is a candidate, never a verdict

**Never identify overlap from the User Story number alone.** The tool matches on story reference *and*
on name/slug, and reports both as **candidates** — because:

- **The same number can mean different scope.** A story may have been rewritten since it was first run.
- **A different number can mean the same scope.** A renumbered or re-raised story describes work that
  is already covered, and matching on the number would miss it entirely.

**The business scope and Acceptance Criteria must be compared** before concluding anything. That
comparison is a human's.

## 5.2 When scope already exists

Explain what exists, then ask which of these is wanted:

1. **Start a new independent run** against the existing scope.
2. **Extend the existing module** with a new Feature.
3. **Add missing CRUD coverage** to the existing module.
4. **Refresh an existing scope** because the requirements changed.

**Never overwrite, continue, or modify a previous run unless the human explicitly requests it.**

# 6. The confirmation payload

Before writing anything, show:

| Field | |
|---|---|
| **Proposed parent module** | name and slug |
| **Proposed feature name** | name and slug — *Feature route only* |
| **Proposed paths** | the exact paths that would be created |
| **Overlap** | whether an overlapping module or Feature already exists, and which |
| **Proposed run scope** | Run Scope Type + Run Type |
| **What is NOT being created** | e.g. "no feature folder — this is CRUD scope" |

Then **wait**. `--dry-run` on `feature scaffold` prints the exact directory and file list, creating
nothing, so the proposal is the real plan rather than a description of one.

# 7. Required question flow

```text
New US
→ Ask: Feature or CRUD?
→ Feature:
   → Collect the Feature US and AC
   → Identify or confirm the parent module
   → inspect-scope: does the module/feature already exist?
   → Propose modules/<module>/features/<feature-name>/
   → Confirm before creating
→ CRUD:
   → Ask: One US or multiple CRUD User Stories?
   → Identify Add / Update / Search / Approve / Reject coverage
   → Collect the relevant USs and ACs
   → inspect-scope: does the module already exist?
   → Propose ONE consolidated module scope
   → Confirm before creating or starting a run
```

**Keep every intake question short and explicit.** Two options, plainly worded, no preamble. The human
is answering a classification question, not reading an essay about why it matters.

# 8. Enforcement — where this is binding

**`CLAUDE.md` triggers the conversation. It is not the authority, and the rule does not depend on it.**
A skill invoked directly — bypassing the conversation entirely — still has to comply:

| Layer | Enforces |
|---|---|
| `CLAUDE.md` | Fires the intake conversation when a story is supplied. Convenience, not enforcement. |
| **`.claude/skills/project-context-skill/SKILL.md` §3.2, Execution Rule 14** | **The binding precondition.** Stage 1 must not propose a module, scaffold a Feature, create a run, or write a Project Context for a newly supplied User Story until intake is answered and confirmed. |
| `featureRegistry.js` / `featureScaffold.js` | Refuse mechanically: no Feature under a nonexistent module, no scaffold of a Proposed Feature, no `features/` folder created eagerly. |
| `activeModule.js` | An invalid Feature pointer throws; it never degrades to module scope. |

The layering is deliberate. A rule that lives only in a prompt file is advice; a rule the tooling
refuses to violate is a rule.

# 9. Structural rules

1. **A Feature is always a child of a module**, never a peer. Every Feature operation names its module.
2. **`features/` is created only when an approved standalone Feature is scaffolded.** A CRUD-only module
   never grows an empty one — an empty `features/` folder reads as "this module has Features".
3. **Feature artifacts stay inside the Feature boundary; module CRUD artifacts stay inside the parent
   module boundary.** Neither writes into the other.
4. **Feature stages are independent** (`module_architecture.md` §5.5). A Feature stage never advances
   the parent module's CRUD stage, and vice versa.
5. **Existing structures are preserved.** Modules created before this rule are valid and are **not
   migrated, moved, or normalized**. They stay exactly as they are.
6. **A skill at Feature scope resolves both `{{MODULE_SLUG}}` and `{{FEATURE_SLUG}}`. A skill at
   module/CRUD scope resolves only `{{MODULE_SLUG}}` and confirms `activeFeature` is null.**

# 10. Tooling

```bash
# The sweep — before anything is created
cli.js inspect-scope [--user-story US-1234] [--name "..."] [--json]

# Standalone Features
cli.js feature list [<module>] [--json]
cli.js feature propose  <module> --name "..." [--user-story US-1234] [--ac-ref <path>]
cli.js feature approve  <module> [<feature>...] --by "Reviewer"
cli.js feature scaffold <module> <feature> [--dry-run]
cli.js feature show     <module> <feature> [--json]
cli.js feature stage    <module> <feature> <stage> --status <Approved|...>

# Scope pointers
cli.js use-feature <module> <feature>   # Feature scope
cli.js use <module>                     # consolidated module/CRUD scope (clears activeFeature)
```

# 11. Non-Goals

This rule does **not**:

- Add a pipeline stage, a Skill, or a branch.
- Change any Skill's Inputs, Allowed Tools, or Expected Artifacts tables beyond the path-resolution
  addition in each Skill's `{{MODULE_SLUG}}` section.
- Migrate, move, or normalize any existing module, Feature, artifact, or run.
- Authorize any action against any environment (`run_scope.md` §10).
- Decide any classification on the human's behalf.

# 12. New Project onboarding (runs before everything above)

> **Added 2026-11-09, user-mandated.** A conversation rule only. It adds no stage, Skill, agent, tool,
> CLI command or state file, and nothing in §1–§11 changes. Its hand-off is a file `project-context-skill`
> already reads: `platform_core_data/knowledge_base/run_configuration.md`.

## 12.1 What it is for

A first-time user should not have to know which input files exist. When the project has no Project
Context yet, Claude asks a few plain questions, shows what it understood, and — only after a yes —
fills in the existing run configuration and starts the existing Stage 1.

**It does not replace the PRD.** Stage 1 still halts without `knowledge_base/PRD.md`
(`project-context-skill` Execution Rule 1). User Stories and Acceptance Criteria collected here are
supplementary and go to the optional `PRD_UserStories.md`. If there is no PRD, ask for it at the summary
step (§12.6), before anything is written. Claude never writes one.

## 12.2 When it fires — the project check

**Fires on:** `New Project`, or any workflow command that needs a Project Context (Start, explore,
create test cases, run manual testing, automate, execute, report).
**Does not fire on:** Help, architecture or documentation questions, "explain how X works", and any
other message that does not start or continue a pipeline stage.

The check is read-only and uses what already exists:

```bash
node platform_core/tools/module_manager/cli.js list --json
```

Plus the `status:` header of each `modules/<m>/context/ProjectContext.md`, and
`knowledge_base/run_configuration.md`. **A Project Context file that exists is not proof of
initialization. Its own `status:` header decides** (the registry copy is a display cache).

| What is found | Meaning | Claude does |
|---|---|---|
| At least one module context whose header reads `Approved` | Initialized | **Skips onboarding.** Existing workflow, unchanged |
| A module context exists with `Pending Review`, `Draft` or `Rejected`; or modules are only `Proposed` | Stage 1 is under way | **Skips onboarding.** Continues the existing Stage 1 review (`/project-context-skill`, `state request-approval` / `approve`). Never restarts onboarding |
| No modules, and `run_configuration.md` already holds an environment or URL | Onboarding was done; Stage 1 has not run | **Skips onboarding.** Checks the PRD (§12.6), then runs `project-context-skill`, or asks for the PRD |
| No modules, and `run_configuration.md` is still the blank template | New project | **Starts onboarding** |
| Anything that disagrees (a registered module with no folder, an unreadable registry) | Inconsistent | **Reports what disagrees and asks.** Writes nothing |

**The first reply of a new-project onboarding is the type question and nothing else** — word for word
as in §12.4. Do not explain the process, list the fields, mention the PRD or ask anything else in that
reply, and collect nothing until the person has answered. Only when the type is already stated (for
example "set up a UI + API project") does it go straight to the fields for that type.

When reporting state, give the Project Context status and the module status as two separate facts.

The original command is kept in the conversation and answered after Stage 1's own approval gate.
**Onboarding approval is not approval for exploration, execution or automation.** Every later gate —
Stage 1 approval, §5.4 pre-flight, Execution Safety, Headed or Headless — is asked as usual.

## 12.3 Explicit `New Project`

Each project has its own data root. If a project already exists, **do not onboard, modify, reset or
overwrite it.** Say plainly:

> This project already exists. A new project needs its own install:
> `agentic-testing init --target <path-to-the-new-project>`. Start there.

## 12.4 The questions

Ask first, as the whole of the reply, and wait for the answer:

> What type of project would you like to test?
>
> 1. UI + API
> 2. API Only

Information may arrive over several messages. Do not ask again for what was already given. Do not
invent a value; an optional item that is not available is recorded as `Not available`.

| | **UI + API** | **API Only** |
|---|---|---|
| Required | Project Name · Application URL · Environment · Module Name · Features to Test | Project Name · API Base URL · Environment · Module Name · Features / API Workflows |
| Optional | User Story / Acceptance Criteria · API documentation · Authentication requirements | Postman Collection or Swagger / OpenAPI · Authentication requirements (type, required headers, environment variables) · User Story / Acceptance Criteria |

**API Only never asks for** a UI URL, browser information, Selenium, Page Objects, locators or a
Headed/Headless choice (that is asked at execution time, as always).
For API Only, an absent API document is recorded `Not available` with a warning that Explorer will
have no contract to read; it does not block.

**Secrets are never typed in chat.** Credentials are recorded only as "required — by role", and the
person is pointed to `knowledge_base/credentials/credentials.json` (git-ignored).

## 12.5 Validation

- Environment is one of Development, Testing, Staging, Production.
- A URL is a well-formed `http(s)` address.
- At least one module and one feature are named.
- A supplied API document is checked for readability only, with no state written:

  ```bash
  node -e "const n=require('./platform_core/tools/api_contract/normalize');const m=n.normalizeContract(require('fs').readFileSync(process.argv[1],'utf8'));console.log(m.format,Object.keys(m.endpoints).length+' endpoints')" <file>
  ```

  An error names the cause (unreadable, unsupported version, no paths). Analysing endpoints is
  Explorer's job, not this step's.

## 12.6 Summary, confirmation, hand-off

1. Show every collected value, what is `Not available`, and what happens next. Ask:
   *"Approve this setup and start the Project Context step?"* **Wait for an explicit yes.**
2. Only then write `knowledge_base/run_configuration.md`, by filling its existing tables:

   | Row | UI + API | API Only |
   |---|---|---|
   | Environment | the environment | the environment |
   | Application URL | the application URL | **`API Base URL` — the same row, relabelled in the file; it is not a UI URL** |
   | Environment notes | authentication requirements, `Project type: UI + API` | authentication requirements, `Project type: API Only` |
   | Modules In Scope | module names | module names |
   | Credentials table | roles only, no values | roles only, no values |

   The supplied features, API-document references and any User Stories go in the sections of the same
   file and in `PRD_UserStories.md`. **The Project Name is shown in the summary but not written to any
   file:** a run configuration never names the project (`project-context-skill` §4).
3. When the PRD is present, invoke `project-context-skill`, unchanged. It produces its normal review. The
   Module Manager records modules exactly as it does today. When the PRD is missing, see **The PRD** below.
4. After Stage 1's approval, offer the original command again. If it no longer applies, say why and ask.
   If onboarding began with `New Project` alone, ask what the person wants to do next.

**The PRD (Stage 1's required input).** Before the summary, check `knowledge_base/PRD.md`. It counts as
missing when the file is absent or unreadable, or is still the installed template (it still contains
`Replace every section below`).

- If it is missing, ask for it in the summary: the person supplies it or says where it is. State that
  Stage 1 cannot run without it.
- **Never write, draft or generate a PRD, and never offer to.** Do not turn the collected features, User
  Stories or Acceptance Criteria into one. They stay supplementary (§12.1).
- After the confirmation, still write `run_configuration.md`, but do not invoke `project-context-skill`.
  Say plainly: *"Project Context is not initialized yet. Stage 1 is waiting for the PRD."* Never describe
  the setup as complete.
- When the PRD is available (the person says so, or §12.2 finds `run_configuration.md` filled and no
  modules), run `project-context-skill` under its normal rules and gate. The original command waits for
  Stage 1's approval.

**Never overwrite an existing, filled `run_configuration.md`.** If one is present, §12.2 applies and
onboarding does not run.

## 12.7 Known limits

- Progress is not stored. If the conversation ends before the confirmation, the answers are given
  again. After the confirmation, the filled `run_configuration.md` is the record.
- This is a conversation rule. A skill invoked directly skips it, but each downstream skill already
  refuses to run without an approved Project Context.
- Any UI-specific demand a downstream skill makes of an API-only project is reported at that point.
  It is not changed here.
