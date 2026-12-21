// Interactive choice of the Automation Project during `init`.
//
// The prompt logic lives here, with `ask` and `log` injected, so it is testable without a terminal. It validates and
// DISPLAYS; it never creates a folder and never saves anything — the install plan that follows lists every directory
// and the config write, and nothing happens until the person confirms THAT.

'use strict';

const path = require('path');
const identity = require('../platform_paths/automationIdentity');

/**
 * @param {Object} o
 * @param {string} o.toolRoot
 * @param {(question: string) => Promise<string>} o.ask
 * @param {(line: string) => void} [o.log]
 * @param {string} [o.cwd]  base for relative answers
 * @returns {Promise<{mode: 'existing'|'new', path: string}|null>} null = skip (leave unconfigured)
 */
async function promptAutomationProject({ toolRoot, ask, log = console.log, cwd = process.cwd() }) {
  const dataRoot = path.join(toolRoot, 'platform_core_data');
  log('Automation Project - where generated automation code will live (kept separate from the platform).');
  log('  1) Select an existing automation project');
  log('  2) Create a new folder for it');
  log('  3) Skip for now (automation stages will refuse until you run agentic-testing automation-root set)');
  for (;;) {
    const choice = (await ask('Choose [1/2/3]: ')).trim();
    if (choice === '3' || choice === '') return null;
    if (choice !== '1' && choice !== '2') continue;
    const mode = choice === '1' ? 'existing' : 'new';
    for (;;) {
      const entered = (await ask(mode === 'existing'
        ? 'Path of the existing automation project (blank to go back): '
        : 'Path of the new folder (blank to go back): ')).trim();
      if (!entered) break;
      const abs = path.resolve(cwd, entered);
      const cand = identity.inspectCandidate(abs, { toolRoot, dataRoot });
      const problems = cand.problems.slice();
      if (mode === 'existing' && !cand.exists) problems.push('does not exist');
      if (mode === 'new' && cand.exists && cand.empty === false) {
        problems.push('already exists and is not empty (choose option 1 to select an existing project)');
      }
      log(`  Resolved path: ${cand.path}${cand.realPath !== cand.path ? ` (real: ${cand.realPath})` : ''}`);
      for (const w of cand.warnings) log(`  note: ${w}`);
      if (problems.length) { log(`  Not usable: ${problems.join('; ')}`); continue; }
      log(`  ${cand.exists ? 'Exists' : 'Will be created when you apply the install plan'}.`);
      if (/^y(es)?$/i.test((await ask('Use this path? [y/N] ')).trim())) return { mode, path: abs };
    }
  }
}

module.exports = { promptAutomationProject };
