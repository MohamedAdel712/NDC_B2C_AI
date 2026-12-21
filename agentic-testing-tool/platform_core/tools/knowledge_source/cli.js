#!/usr/bin/env node
// External Knowledge Sources — read-only, human-approved, project-scoped. See README.md.
//
//   node .../cli.js register        --file <definition.json> --by "<name>"
//   node .../cli.js approve         --source <id> --approved-by "<name>" --reason "..." [--fingerprint <sha256>]
//   node .../cli.js list            [--json]
//   node .../cli.js unregister      --source <id> --by "<name>" --reason "..."      also deletes the source's cache
//   node .../cli.js validate-access --source <id>                                   asks the remote for its head; downloads nothing
//   node .../cli.js sync            --source <id> [--force]                         on demand only; skips the download when nothing changed
//   node .../cli.js sync-all        [--run <run folder>] [--force]                  diagnostic: the lifecycle's check of every approved source (Stage 1 does it automatically)
//   node .../cli.js capabilities    --source <id>
//   node .../cli.js freshness       --source <id> [--remote]                        exit 2 = not current, or remote unreachable
//   node .../cli.js search          --source <id> <terms...> [--path <glob>] [--entity <name>] [--identifier-kind <kind>]
//                                   [--role <role>] [--kind authored|generated] [--top <n>] [--evidence section|unit]
//                                   [--units-per-section <1-5>] [--run <run folder>] [--module <m>]
//   node .../cli.js context        --source <id> [--module <m>] [--feature <f>] [--identifier <id>] [<terms...>] [--top <n>] [--evidence section|unit]
//                                   [--units-per-section <1-5>] [--run <run folder>]
//   node .../cli.js read            --source <id> --path <document path> --lines <n | n-m> [--max-lines <n>] [--max-chars <n>] [--run <run folder>] [--module <m>]
//                                   the exact cited lines, from the local cache only; never syncs
//                                   (on search and read, --module only labels the call in the run's telemetry; it filters nothing.
//                                    With --run, Stage 1's approval check matches the calls to the module's Retrieval record.)
//   node .../cli.js snapshot        --source <id>                                   text-free snapshot of the cached version (also taken by sync)
//   node .../cli.js history         --source <id>                                   the snapshots held, and which are comparable
//   node .../cli.js compare         --source <id> [--from <commit>] [--to <commit>] changes between two snapshots; exit 2 = NO_BASELINE
//   node .../cli.js relationships | impact-candidates                               not implemented here: exit 2, nothing inferred
//                                   (impact candidates: a later run_manager analysis)
//
// Output is JSON for every read command (and for every command with --json).
// Exit codes: 0 ok · 1 error or refusal · 2 unavailable, stale, or unsupported.

'use strict';

const fs = require('fs');
const path = require('path');
const ks = require('./index');
const { track } = require('./telemetry');
const { termsSha256 } = require('./retrievalEvidence');

const BOOLEAN_FLAGS = new Set(['json', 'remote', 'force']);

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      if (!BOOLEAN_FLAGS.has(k) && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) { a[k] = argv[i + 1]; i += 1; } else a[k] = true;
    } else a._.push(argv[i]);
  }
  return a;
}
const str = (a, k) => (typeof a[k] === 'string' ? a[k] : undefined);
const int = (a, k) => { const v = str(a, k); if (v === undefined) return undefined; const n = Number(v); if (!Number.isInteger(n)) throw new ks.KnowledgeSourceError(`--${k} must be a whole number.`, 'INVALID_ARGUMENT'); return n; };
/** A read that names a run uses that run's pinned snapshot (recording it first when the run has none yet); a legacy run stays unpinned. */
const runContext = (a, roots) => { const run = runOf(a); if (run === undefined) return {}; return ks.prepareRun(roots, run).pinned ? { run } : {}; };
/**
 * What the Stage 1 approval check needs to know about a call: whether it used the run's pinned snapshot and which version.
 * (The key is not `pinned`: telemetry redacts any key that looks like a secret, and "pin" is one of its patterns.)
 */
const snapshotMeta = (res) => ({ snapshotMode: res.snapshot && res.snapshot.pinned ? 'pinned' : 'unpinned', versionId: res.snapshot ? res.snapshot.versionId : null });
const sourceOf = (a) => { const s = str(a, 'source'); if (!s) throw new ks.KnowledgeSourceError('--source <id> is required.', 'INVALID_ARGUMENT'); return s; };
const print = (value) => console.log(JSON.stringify(value, null, 2));
/** --run is optional telemetry; a bare --run with no folder is a mistake, not a request for none. */
const runOf = (a) => { if (a.run === undefined) return undefined; if (typeof a.run !== 'string') throw new ks.KnowledgeSourceError('--run needs a run folder name.', 'INVALID_ARGUMENT'); return a.run; };

/** The project is always the one this working folder resolves to. There is no option to point at another. */
function projectRoots() {
  // eslint-disable-next-line global-require
  const { resolveRoots } = require('../platform_paths/paths');
  const r = resolveRoots({ startDir: process.cwd(), fresh: true });
  return { toolRoot: r.toolRoot, dataRoot: r.dataRoot, targetRoot: r.targetRoot };
}

function main(argv, { roots = projectRoots() } = {}) {
  const a = parseArgs(argv);
  const [command, ...rest] = a._;
  switch (command) {
    case 'register': {
      const file = str(a, 'file');
      if (!file) throw new ks.KnowledgeSourceError('--file <definition.json> is required.', 'INVALID_ARGUMENT');
      let definition;
      try { definition = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8').replace(/^﻿/, '')); } catch { throw new ks.KnowledgeSourceError('The definition file could not be read as JSON.', 'INVALID_ARGUMENT'); }
      const r = ks.register(roots, definition, { by: str(a, 'by') });
      if (a.json) print(r); else console.log(`Registered "${r.id}" as proposed (fingerprint ${r.fingerprint}). Nothing can be read until a named human approves it:\n  approve --source ${r.id} --approved-by "<name>" --reason "..."`);
      return 0;
    }
    case 'approve': {
      const r = ks.approve(roots, sourceOf(a), { by: str(a, 'approved-by'), reason: str(a, 'reason'), fingerprint: str(a, 'fingerprint') });
      if (a.json) print(r); else console.log(`"${r.id}" approved by ${r.approvedBy} (fingerprint ${r.fingerprint}). Any change to its definition makes this approval stale.`);
      return 0;
    }
    case 'list': {
      const r = ks.list(roots);
      if (a.json) print(r); else if (!r.length) console.log('No knowledge source is registered for this project.'); else for (const s of r) console.log(`${s.id}  ${s.status.padEnd(14)} ${s.repoUrl} (${s.branch})${s.approvedBy ? `  approved by ${s.approvedBy}` : ''}`);
      return 0;
    }
    case 'unregister': {
      const r = ks.unregister(roots, sourceOf(a), { by: str(a, 'by'), reason: str(a, 'reason') });
      if (a.json) print(r); else console.log(`"${r.id}" removed from the registry. Cache ${r.cacheRemoved ? 'deleted' : 'was not present'}.`);
      return 0;
    }
    case 'validate-access': print(ks.validateAccess(roots, sourceOf(a))); return 0;
    case 'sync': print(ks.sync(roots, sourceOf(a), { force: Boolean(a.force) })); return 0;
    case 'sync-all': {
      const run = runOf(a);
      let r;
      if (run === undefined) r = ks.syncAll(roots, { force: Boolean(a.force) });
      else {
        if (ks.runPins.runMode(roots.dataRoot, run) === 'legacy') throw new ks.KnowledgeSourceError('This run started its Project Context before run-scoped snapshots existed. It is not migrated; its reads stay unpinned.', 'INVALID_ARGUMENT');
        r = ks.ensureRunSync(roots, run, { trigger: 'sync-all' });
      }
      print(r);
      const unusable = (r.sources || []).some((s) => !s.usable || s.potentiallyOutdated);
      return r.error || r.registryError || unusable ? 2 : 0;
    }
    case 'capabilities': print(ks.capabilities(roots, sourceOf(a), runContext(a, roots))); return 0;
    case 'freshness': {
      const r = ks.freshness(roots, sourceOf(a), { remote: Boolean(a.remote), ...runContext(a, roots) });
      print(r);
      return r.status === 'current' && !r.remoteError ? 0 : 2;
    }
    case 'search': {
      const rc = runContext(a, roots);
      const r = track({ dataRoot: roots.dataRoot, run: runOf(a), tool: 'knowledge_source.search', meta: { sourceId: str(a, 'source'), module: str(a, 'module') ?? null, evidence: str(a, 'evidence') ?? 'section', termsSha256: termsSha256(rest) } },
        () => ks.search(roots, sourceOf(a), { terms: rest, path: str(a, 'path') ? [str(a, 'path')] : undefined, entity: str(a, 'entity'), identifierKind: str(a, 'identifier-kind'), role: str(a, 'role'), kind: str(a, 'kind'), top: int(a, 'top'), evidence: str(a, 'evidence'), unitsPerSection: int(a, 'units-per-section') }, rc),
        (res) => ({ count: res.count, metadata: { sourceId: res.sourceId, termCount: res.query.terms.length, top: res.query.top ?? null, evidence: res.query.evidence ?? 'section', unitsPerSection: res.query.unitsPerSection ?? 1, knowledgeCommit: res.freshness.knowledgeCommit, ...snapshotMeta(res) } }));
      print(r);
      return 0;
    }
    case 'context': {
      const rc = runContext(a, roots);
      const r = track({ dataRoot: roots.dataRoot, run: runOf(a), tool: 'knowledge_source.context', meta: { sourceId: str(a, 'source'), module: str(a, 'module') ?? null, feature: str(a, 'feature') ?? null, evidence: str(a, 'evidence') ?? 'section', termsSha256: termsSha256(rest) } },
        () => ks.context(roots, sourceOf(a), { module: str(a, 'module'), feature: str(a, 'feature'), identifier: str(a, 'identifier'), terms: rest, top: int(a, 'top'), evidence: str(a, 'evidence'), unitsPerSection: int(a, 'units-per-section') }, rc),
        (res) => ({ count: res.documentedContext.length + res.unverifiedStatements.length, metadata: { sourceId: res.sourceId, module: res.request.module, feature: res.request.feature, documentedCount: res.documentedContext.length, evidence: str(a, 'evidence') ?? 'section', unitsPerSection: int(a, 'units-per-section') ?? 1, knowledgeCommit: res.freshness.knowledgeCommit, ...snapshotMeta(res) } }));
      print(r);
      return 0;
    }
    case 'read': {
      const rc = runContext(a, roots);
      const r = track({ dataRoot: roots.dataRoot, run: runOf(a), tool: 'knowledge_source.read', meta: { sourceId: str(a, 'source'), module: str(a, 'module') ?? null, maxLines: int(a, 'max-lines') ?? null } },
        () => ks.read(roots, sourceOf(a), { path: str(a, 'path'), lines: str(a, 'lines'), maxLines: int(a, 'max-lines'), maxChars: int(a, 'max-chars') }, rc),
        (res) => ({ count: res.lines.count, metadata: { sourceId: res.source.id, citation: res.citation, charsReturned: res.text === null ? 0 : res.text.length, withheld: res.text === null, truncated: res.truncated, classification: res.classification, knowledgeCommit: res.source.commit, ...snapshotMeta(res) } }));
      print(r);
      return 0;
    }
    case 'compare': print(ks.compare(roots, sourceOf(a), { from: str(a, 'from'), to: str(a, 'to') })); return 0;
    case 'history': print(ks.history(roots, sourceOf(a))); return 0;
    case 'snapshot': print(ks.snapshot(roots, sourceOf(a))); return 0;
    case 'relationships': return ks.relationships();
    case 'impact-candidates': return ks.impactCandidates();
    default:
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').filter((l) => l.startsWith('//')).slice(0, 30).map((l) => l.slice(3)).join('\n'));
      return command ? 1 : 0;
  }
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (err) {
    // Messages are written by this tool and never carry source content; an unexpected error shows its code only.
    const known = err instanceof ks.KnowledgeSourceError || (err && typeof err.code === 'string' && /^[A-Z_]+$/.test(err.code));
    console.error(known ? `${err.code}: ${String(err.message)}` : 'ERROR: unexpected failure in the knowledge source tool.');
    process.exitCode = known && ks.UNAVAILABLE_CODES.has(err.code) ? 2 : 1;
  }
}
module.exports = { main, parseArgs };
