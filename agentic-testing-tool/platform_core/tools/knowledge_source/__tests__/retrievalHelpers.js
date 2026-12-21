'use strict';

// Test helpers for Stage 1 retrieval: they drive the REAL knowledge_source CLI (`main`, in this process) with `--run`, so the
// telemetry the approval check reads is written by the product code, never by the test. Everything happens in disposable
// projects; no real run, cache or repository is touched.

const cli = require('../cli');
const runPins = require('../runPin');
const { collectSpans } = require('../retrievalEvidence');
const recorder = require('../../observability/recorder');

/** Runs one CLI command in-process. Returns the parsed JSON it printed; throws what the CLI throws. */
function run(roots, argv) {
  const orig = console.log; const origErr = console.error;
  let out = '';
  console.log = (s) => { out += `${s}\n`; };
  console.error = () => {};
  try { cli.main(argv, { roots }); } finally { console.log = orig; console.error = origErr; }
  try { return JSON.parse(out); } catch { return out; }
}

/** One Queries-table row for a call, in the shape the Project Context template asks for. */
const row = (source, command, aimedAt, result, items) => [source, `\`${command}\``, aimedAt, result, String(items)];

/**
 * The `context` query Rule 15 starts with, for one module, made through the CLI with the run's pin.
 * @returns {string[]} the Queries row describing it
 */
function contextQuery(roots, runName, source, moduleName, { evidence = 'unit' } = {}) {
  const argv = ['context', '--source', source, '--module', moduleName, '--run', runName, ...(evidence ? ['--evidence', evidence] : [])];
  let result = 'OK'; let items = 0;
  try { const r = run(roots, argv); items = r.documentedContext.length + r.unverifiedStatements.length; } catch (err) { result = `exit 1 ${err.code || 'ERROR'}`; items = 0; }
  return row(source, argv.join(' ').replace(/^context /, 'context '), 'the module', result, items);
}

/** A targeted search through the CLI. Returns its Queries row. */
function searchQuery(roots, runName, source, terms, { moduleName, evidence = 'unit', extra = [] } = {}) {
  const argv = ['search', '--source', source, ...terms, '--run', runName, ...(moduleName ? ['--module', moduleName] : []), ...(evidence ? ['--evidence', evidence] : []), ...extra];
  let result = 'OK'; let items = 0;
  try { items = run(roots, argv).count; } catch (err) { result = `exit 1 ${err.code || 'ERROR'}`; }
  return row(source, argv.join(' '), 'a §2 area', result, items);
}

/** A bounded read through the CLI. Returns its Queries row. */
function readQuery(roots, runName, source, docPath, lines, { moduleName, maxLines = 20 } = {}) {
  const argv = ['read', '--source', source, '--path', docPath, '--lines', lines, ...(maxLines ? ['--max-lines', String(maxLines)] : []), '--run', runName, ...(moduleName ? ['--module', moduleName] : [])];
  let result = 'OK'; let items = 0;
  try { items = run(roots, argv).lines.count; } catch (err) { result = `exit 1 ${err.code || 'ERROR'}`; }
  return row(source, argv.join(' '), 'a citation', result, items);
}

/** A "#### Queries" section (and nothing else) for a Project Context body. */
function queriesTable(rows) {
  return `#### Queries\n\n| Source | Query | Aimed at | Result | Items returned |\n|---|---|---|---|---|\n${rows.map((r) => `| ${r.join(' | ')} |`).join('\n')}\n`;
}

/** The usable sources a run recorded, in the shape readiness uses. */
const usableIds = (dataRoot, runName) => {
  const d = runPins.readPinDoc(dataRoot, runName);
  return d ? Object.values(d.sources).filter((s) => runPins.USABLE.includes(s.status) && s.versionId).map((s) => s.id) : [];
};

/** The knowledge tool spans a run's telemetry holds right now (what the approval check reads). */
const spansOf = (dataRoot, runName) => collectSpans(recorder.readEvents({ runFolder: runName, dataRoot }).events);

module.exports = { run, row, contextQuery, searchQuery, readQuery, queriesTable, usableIds, spansOf };
