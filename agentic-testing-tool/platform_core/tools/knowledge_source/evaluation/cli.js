#!/usr/bin/env node
// Knowledge retrieval evaluation — read-only checks over a gap dataset. See ../README.md.
//
//   node .../evaluation/cli.js validate         --file <dataset.json>                       exit 1 = problems found
//   node .../evaluation/cli.js summary          --file <dataset.json>
//   node .../evaluation/cli.js verify-citations --file <dataset.json>                       re-reads every cited range with `read`; exit 1 = a citation failed
//   node .../evaluation/cli.js replay           --file <dataset.json>                       re-runs the recorded first-pass queries
//
// Nothing here writes, syncs, or approves a label.

'use strict';

const fs = require('fs');
const path = require('path');
const ev = require('./dataset');
const ks = require('../index');

function parse(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--') && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) { a[argv[i].slice(2)] = argv[i + 1]; i += 1; } else if (argv[i].startsWith('--')) a[argv[i].slice(2)] = true; else a._.push(argv[i]);
  }
  return a;
}
const roots = () => {
  // eslint-disable-next-line global-require
  const r = require('../../platform_paths/paths').resolveRoots({ startDir: process.cwd(), fresh: true });
  return { toolRoot: r.toolRoot, dataRoot: r.dataRoot, targetRoot: r.targetRoot };
};

function main(argv, { projectRoots } = {}) {
  const a = parse(argv);
  const [command] = a._;
  if (!['validate', 'summary', 'verify-citations', 'replay'].includes(command)) { console.log(fs.readFileSync(__filename, 'utf8').split('\n').filter((l) => l.startsWith('//')).slice(0, 8).map((l) => l.slice(3)).join('\n')); return command ? 1 : 0; }
  if (typeof a.file !== 'string') { console.error('INVALID_ARGUMENT: --file <dataset.json> is required.'); return 1; }
  let dataset;
  try { dataset = JSON.parse(fs.readFileSync(path.resolve(a.file), 'utf8').replace(/^﻿/, '')); } catch { console.error('INVALID_ARGUMENT: the dataset could not be read as JSON.'); return 1; }
  const check = ev.validateDataset(dataset);
  if (command === 'validate') { console.log(JSON.stringify(check, null, 2)); return check.valid ? 0 : 1; }
  if (!check.valid) { console.error(`The dataset is invalid (${check.problems.length} problem(s)). Run validate.`); return 1; }
  if (command === 'summary') { console.log(JSON.stringify(ev.summarize(dataset), null, 2)); return 0; }
  const r = projectRoots || roots();
  if (command === 'verify-citations') { const out = ev.verifyCitations(dataset, r, {}); console.log(JSON.stringify({ checked: out.checked, verified: out.verified, failed: out.failed }, null, 2)); return out.failed.length ? 1 : 0; }
  console.log(JSON.stringify(ev.replayQueries(dataset, r, {}), null, 2));
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (err) {
    console.error(err instanceof ks.KnowledgeSourceError ? `${err.code}: ${err.message}` : 'ERROR: unexpected failure in the evaluation tool.');
    process.exitCode = 1;
  }
}
module.exports = { main };
