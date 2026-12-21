// Project-level configuration that makes the platform reusable across projects and automation frameworks.
//
// Everything here is OPTIONAL and has NO project default: an absent key means "not declared", and the platform
// then behaves as before (the Framework Decision Gate asks; the Automation Summary names the run command; no
// extension is enabled). Nothing here is project-, SHAFT- or Java-specific.
//
//   platform.config.json
//   {
//     "automation": {
//       "projectRoot": "...",                                     (Phase 1, unchanged)
//       "framework": { "id": "...", "language": "...", "buildTool": "...",
//                      "profile": "shaft-java-ui" | null,        a named generation profile the skills define
//                      "standards": "knowledge_base/automation_framework.md" },   relative to the data root
//       "commands":  { "test": "..." },                            project default; a run's Automation Summary wins
//       "placement": { "page": "src/pages/{modulePath}/{Name}Page.ts", "test": "tests/{module}/{name}.spec.ts", ... }
//                                                                 explicit placement templates, relative to the
//                                                                 Automation Root (automation_lifecycle/placement.js)
//     },
//     "environments": { "<name>": { "description": "..." } },    names only — URLs stay in run configuration,
//                                                                 secrets stay in credentials/env
//     "extensions": ["<name>"]                                    opt-in domain packs; absent = none enabled.
//                                                                 The general core provides NO extension: a
//                                                                 distribution that ships one adds it to
//                                                                 KNOWN_EXTENSIONS (an unknown name is reported)
//   }
//
// Invalid values are REPORTED (roots.project.problems; `doctor` fails on them) and ignored — they never make the
// platform unresolvable, the same isolation Fix A gives the Automation Root. Declaring a framework is recorded
// configuration, not a claim that the platform has an integration for it.

'use strict';

const path = require('path');

// Extensions this build provides, name -> what it provides. Empty in the general core: nothing is enabled, and a
// configured name is reported as unknown. A distribution that ships an extension registers it here; its tools guard
// their entry points with requireExtension()/cliRequiresExtension().
const KNOWN_EXTENSIONS = Object.freeze({});
const KNOWN_PROFILES = Object.freeze({
  'shaft-java-ui': 'Java/SHAFT UI generation profile (automation-skill §8)',
});

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;

function readFramework(raw, problems) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) { problems.push('automation.framework must be an object'); return null; }
  const allowed = ['id', 'language', 'buildTool', 'profile', 'standards'];
  for (const k of Object.keys(raw)) if (!allowed.includes(k)) problems.push(`automation.framework.${k} is not a known key (${allowed.join(', ')})`);
  const out = {};
  for (const k of ['id', 'language', 'buildTool']) {
    if (raw[k] === undefined || raw[k] === null) out[k] = null;
    else if (isText(raw[k])) out[k] = raw[k].trim();
    else { problems.push(`automation.framework.${k} must be a non-empty string`); out[k] = null; }
  }
  out.profile = null;
  if (raw.profile !== undefined && raw.profile !== null) {
    if (KNOWN_PROFILES[raw.profile]) out.profile = raw.profile;
    else problems.push(`automation.framework.profile "${raw.profile}" is not a profile this platform defines (${Object.keys(KNOWN_PROFILES).join(', ')})`);
  }
  out.standards = null;
  if (raw.standards !== undefined && raw.standards !== null) {
    const s = String(raw.standards).replace(/\\/g, '/');
    if (!isText(raw.standards) || ABSOLUTE.test(s) || s.split('/').includes('..')) problems.push('automation.framework.standards must be a path relative to the data root (no absolute path, no "..")');
    else out.standards = s;
  }
  return Object.freeze(out);
}

function readCommands(raw, problems) {
  if (raw === undefined || raw === null) return Object.freeze({ test: null });
  if (typeof raw !== 'object' || Array.isArray(raw)) { problems.push('automation.commands must be an object'); return Object.freeze({ test: null }); }
  for (const k of Object.keys(raw)) if (k !== 'test') problems.push(`automation.commands.${k} is not a known key (test)`);
  if (raw.test !== undefined && raw.test !== null && !isText(raw.test)) { problems.push('automation.commands.test must be a non-empty string'); return Object.freeze({ test: null }); }
  return Object.freeze({ test: isText(raw.test) ? raw.test.trim() : null });
}

// Placement templates: the highest-precedence source for WHERE new automation files go (automation_lifecycle/placement.js).
// Kinds and tokens are fixed so a typo is reported rather than silently producing a different path.
const PLACEMENT_KINDS = Object.freeze(['page', 'locator', 'test', 'testData', 'helper']);
const PLACEMENT_TOKENS = Object.freeze(['app', 'App', 'appArea', 'module', 'Module', 'modulePath', 'Name', 'name']);

function readPlacement(raw, problems) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) { problems.push('automation.placement must be an object of { "<kind>": "<path template>" }'); return null; }
  const out = {};
  for (const [kind, tpl] of Object.entries(raw)) {
    if (!PLACEMENT_KINDS.includes(kind)) { problems.push(`automation.placement.${kind} is not a known kind (${PLACEMENT_KINDS.join(', ')})`); continue; }
    if (tpl === null) { out[kind] = null; continue; } // explicitly "not used by this project" (e.g. no separate locator files)
    const s = isText(tpl) ? tpl.trim().replace(/\\/g, '/') : '';
    if (!s || ABSOLUTE.test(s) || s.split('/').includes('..')) { problems.push(`automation.placement.${kind} must be a path template relative to the Automation Root (no absolute path, no "..")`); continue; }
    const unknown = (s.match(/\{[^}]*\}/g) || []).map((t) => t.slice(1, -1)).filter((t) => !PLACEMENT_TOKENS.includes(t));
    if (unknown.length) { problems.push(`automation.placement.${kind} uses unknown token(s) ${unknown.map((t) => `{${t}}`).join(', ')} (known: ${PLACEMENT_TOKENS.map((t) => `{${t}}`).join(' ')})`); continue; }
    if (!/\{(Name|name)\}/.test(s)) { problems.push(`automation.placement.${kind} must contain {Name} or {name} so each file gets its own path`); continue; }
    if (!/\{(Name|name)\}[^/]*\.[A-Za-z0-9]+$/.test(s)) { problems.push(`automation.placement.${kind} must end in a file name that contains {Name} or {name} and has an extension (e.g. {Name}_Page.java)`); continue; }
    if (s.split('/').some((seg) => seg === '' || seg === '.')) { problems.push(`automation.placement.${kind} has an empty or "." path segment`); continue; }
    out[kind] = s;
  }
  return Object.keys(out).length ? Object.freeze(out) : null;
}

function readEnvironments(raw, problems) {
  if (raw === undefined || raw === null) return Object.freeze({});
  if (typeof raw !== 'object' || Array.isArray(raw)) { problems.push('environments must be an object of { "<name>": { "description": "..." } }'); return Object.freeze({}); }
  const out = {};
  for (const [name, v] of Object.entries(raw)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) { problems.push(`environments."${name}" is not a valid environment name (letters, digits, - and _)`); continue; }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) { problems.push(`environments.${name} must be an object`); continue; }
    const extra = Object.keys(v).filter((k) => k !== 'description');
    if (extra.length) problems.push(`environments.${name}: only "description" is allowed here (${extra.join(', ')} given) — addresses belong in run configuration and secrets in credentials`);
    out[name] = Object.freeze({ description: isText(v.description) ? v.description : null });
  }
  return Object.freeze(out);
}

function readExtensions(raw, problems, known = KNOWN_EXTENSIONS) {
  if (raw === undefined || raw === null) return Object.freeze([]);
  if (!Array.isArray(raw)) { problems.push('extensions must be an array of extension names'); return Object.freeze([]); }
  const out = [];
  for (const e of raw) {
    if (typeof e === 'string' && Object.prototype.hasOwnProperty.call(known, e)) { if (!out.includes(e)) out.push(e); } else problems.push(`extensions: "${e}" is not an extension this platform provides (${Object.keys(known).join(', ') || 'none are provided by this build'})`);
  }
  return Object.freeze(out);
}

/**
 * @param {object} config  the merged platform.config.json (+ permitted local overrides)
 * @param {{dataRoot: string, notes?: string[], knownExtensions?: object}} ctx  `notes` are problems found while
 *   loading (e.g. ignored local keys); `knownExtensions` replaces the build's registry (tests, distributions)
 */
function readProjectConfig(config, { dataRoot, notes = [], knownExtensions = KNOWN_EXTENSIONS } = {}) {
  const problems = [...notes];
  const automation = (config && config.automation) || {};
  const framework = readFramework(automation.framework, problems);
  const project = {
    framework,
    standardsPath: framework && framework.standards && dataRoot ? path.join(dataRoot, framework.standards).split(path.sep).join('/') : null,
    commands: readCommands(automation.commands, problems),
    placement: readPlacement(automation.placement, problems),
    environments: readEnvironments(config && config.environments, problems),
    extensions: readExtensions(config && config.extensions, problems, knownExtensions),
    problems: Object.freeze(problems),
  };
  return Object.freeze(project);
}

class ExtensionNotEnabledError extends Error {
  constructor(name, purpose, known = KNOWN_EXTENSIONS) {
    super(`The "${name}" extension is not enabled for this project, so ${purpose} cannot be used. ` +
      `Enable it deliberately by adding "${name}" to "extensions" in platform.config.json (it is project configuration, ` +
      `committed with the project). ${known[name] ? `It provides: ${known[name]}.` : ''}`);
    this.name = 'ExtensionNotEnabledError';
    this.code = 'EXTENSION_NOT_ENABLED';
    this.extension = name;
  }
}

const extensionEnabled = (roots, name) => Boolean(roots && roots.project && roots.project.extensions.includes(name));

/**
 * Throws EXTENSION_NOT_ENABLED unless the project enables `name`. Resolves roots the normal way unless given.
 * Tools of an extension call this at their CLI entry point.
 */
function requireExtension(name, { roots, purpose = 'this command', knownExtensions = KNOWN_EXTENSIONS } = {}) {
  if (!Object.prototype.hasOwnProperty.call(knownExtensions, name)) throw new Error(`Unknown extension "${name}".`);
  // eslint-disable-next-line global-require
  const r = roots || require('./paths').resolveRoots();
  if (!extensionEnabled(r, name)) throw new ExtensionNotEnabledError(name, purpose, knownExtensions);
  return true;
}

/**
 * CLI entry-point guard: true when the extension is enabled; otherwise prints the refusal (with its code), sets a
 * non-zero exit code and returns false. A project whose configuration cannot be resolved is treated as NOT enabled.
 */
function cliRequiresExtension(name, purpose) {
  try {
    requireExtension(name, { purpose });
    return true;
  } catch (err) {
    console.error(`${err.code || 'EXTENSION_NOT_ENABLED'}: ${err.message}`);
    process.exitCode = 1;
    return false;
  }
}

module.exports = { KNOWN_EXTENSIONS, KNOWN_PROFILES, PLACEMENT_KINDS, PLACEMENT_TOKENS, readProjectConfig, extensionEnabled, requireExtension, cliRequiresExtension, ExtensionNotEnabledError };
