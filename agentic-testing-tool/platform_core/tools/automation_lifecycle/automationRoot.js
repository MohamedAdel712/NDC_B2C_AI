// Automation Root Resolution — the one place any stage learns WHERE automation code lives.
//
// CLEAN START (user-mandated): there is exactly ONE home for executable automation code — the
// configured Automation Root (platform.config.json `automation.projectRoot`; there is no default). It is the same for every module, every stage (4A generation, 5A execution,
// 5H self-healing) and every framework. Nothing is generated into the Tool Root, into a module's data
// directory, or into any legacy baseline.
//
// EVERY stage resolves through this function. No skill, script, or agent hardcodes the path.
//
// THE MODULE-DIRECTORY GUARD: a `modules/{slug}/automation/tests_*` directory is automation code living
// in module data — exactly what this layout forbids. If one exists, resolution STOPS and reports rather
// than silently preferring the Automation Root, because someone may be editing files they believe are
// live. (Module `automation/` may hold plans and reports — Markdown — never a `tests_*` project.)

const fs = require('fs');
const path = require('path');

// One error class for every Automation Root failure (MISSING_ROOTS, MODULE_DIR_FORBIDDEN and the configuration /
// identity codes AUTOMATION_ROOT_*), so a caller can catch one type.
const { AutomationRootError } = require('../platform_paths/automationIdentity');

function toPosix(p) {
  return String(p).split(path.sep).join('/');
}

/** `tests_*` project directories under modules/{slug}/automation/ — there must be none. */
function forbiddenModuleProjects(modulesDir, slug, fsImpl = fs) {
  const dir = path.join(modulesDir, slug, 'automation');
  let entries = [];
  try { entries = fsImpl.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isDirectory() && /^tests_/.test(e.name)).map((e) => toPosix(path.join(dir, e.name)));
}

/**
 * Resolves where `slug`'s automation code lives: always the configured Automation Root.
 *
 * @param {string} slug
 * @param {{modulesDir: string, automationRoot: string, fs?: object}} opts
 * @returns {{slug: string, mode: 'automation-root', root: string, exists: boolean, ownedPaths: string[],
 *            suite: null, framework: null, state: 'n/a'}}
 * @throws {AutomationRootError} MISSING_ROOTS, or MODULE_DIR_FORBIDDEN when automation code sits in module data.
 */
function resolveAutomationRoot(slug, opts = {}) {
  const fsImpl = opts.fs || fs;
  const { modulesDir } = opts;
  const automationRoot = opts.automationRoot || opts.baselineRoot; // baselineRoot: pre-clean-start alias
  if (!modulesDir || !automationRoot) {
    throw new AutomationRootError(
      'resolveAutomationRoot requires `modulesDir` and `automationRoot` (platform.config.json ' +
      '`automation.projectRoot`) — neither may be inferred.',
      'MISSING_ROOTS'
    );
  }
  const stray = forbiddenModuleProjects(modulesDir, slug, fsImpl);
  if (stray.length) {
    throw new AutomationRootError(
      `Module "${slug}" has automation code inside its data directory:\n  ${stray.join('\n  ')}\n` +
      'Automation code lives ONLY in the Automation Root ' +
      `(${toPosix(path.resolve(automationRoot))}). This directory is not a usable working copy — stopping instead ` +
      'of choosing for you. Inspect it, then remove it yourself; the platform never deletes it.',
      'MODULE_DIR_FORBIDDEN'
    );
  }
  const root = path.resolve(automationRoot);
  return {
    slug,
    mode: 'automation-root',
    root: toPosix(root),
    framework: null,
    state: 'n/a',
    ownedPaths: [],
    suite: null,
    exists: fsImpl.existsSync(root),
  };
}

/**
 * Standalone assertion: no module keeps a `tests_*` project in its data directory.
 * @param {string} slug
 * @param {{modulesDir: string, fs?: object}} opts
 * @returns {{ok: boolean, checkedPath: string, message: string}}
 */
function assertModuleDirRetired(slug, opts = {}) {
  const stray = forbiddenModuleProjects(opts.modulesDir, slug, opts.fs || fs);
  return {
    ok: stray.length === 0,
    checkedPath: stray[0] || toPosix(path.join(opts.modulesDir, slug, 'automation')),
    message: stray.length
      ? `AUTOMATION CODE IN MODULE DATA: ${stray.join(', ')} exists for module "${slug}". Do not use it.`
      : `Confirmed: module "${slug}" holds no tests_* project in its data directory.`,
  };
}

module.exports = {
  AutomationRootError,
  forbiddenModuleProjects,
  resolveAutomationRoot,
  assertModuleDirRetired,
};
