---
id: PREREQ-GIT-REMOTE
name: Read-only access to a remote Git repository
kind: capability
scope: platform
required_by: []
optional_for: []
detection: "git --version, plus node platform_core/tools/knowledge_source/cli.js validate-access --source <id>"
absence_behavior: degrade
version: 1
last_updated: 2026-11-14
---

# PREREQ-GIT-REMOTE — read-only access to a remote Git repository

## Purpose

Lets the External Knowledge Sources tool
([`../tools/knowledge_source/`](../tools/knowledge_source/)) read an approved documentation repository.

## Why it exists separately from `PREREQ-GIT`

[`PREREQ-GIT`](PREREQ-GIT.md) is local only: no remote, no credential. This prerequisite is the one place
the platform contacts a remote repository, and it only ever reads.

## What it needs

- Git on `PATH` (the same Git as `PREREQ-GIT`).
- Network access to the repository's host.
- Read access through the machine's **existing** Git authentication (a credential helper or an SSH key).
  The platform never asks for, stores, or passes a credential, and it refuses a repository URL that
  contains one.

## Detection

```bash
git --version
node platform_core/tools/knowledge_source/cli.js validate-access --source <id>
```

`validate-access` asks the remote for the branch head and downloads nothing. It works only for a source a
named human has already approved.

## If absent

`absence_behavior: degrade`.

- No Git, no network, or no read access: `sync` and `validate-access` fail with `SOURCE_UNAVAILABLE` or
  `ACCESS_DENIED` (exit `2` or `1`). Nothing is read.
- A cache from an earlier synchronization keeps working. Its results are labelled by age, and
  `freshness --remote` reports that the repository could not be reached.
- No pipeline stage depends on this prerequisite. Work continues without external knowledge, and the gap is
  stated rather than filled in from memory.

## What this prerequisite is not

- **Not write access.** Only read-only Git commands can run.
- **Not permission to read any repository.** Each source is registered and approved by a named human, and
  the approval covers one exact definition.
- **Not a requirement of any Skill.** No Skill lists it today.

## Related

- [`../../workflows_and_pipelines/pipeline/pipeline.md`](../../workflows_and_pipelines/pipeline/pipeline.md) §6 Rule 9 (ii).
- [`../tools/knowledge_source/README.md`](../tools/knowledge_source/README.md).
