// Automation Code Placement — the ONE place any stage decides WHERE a new automation file goes.
//
// Project-agnostic. Nothing here assumes a project, SHAFT, Java, Maven, AdminPages or PortalPages. Placement for each
// kind of file (page, locator, test, testData, helper) comes from, in order:
//
//   1. explicit project configuration   platform.config.json -> automation.placement (projectConfig.readPlacement)
//   2. an approved framework standard    a generation profile the platform defines (today only `shaft-java-ui`,
//                                        automation-skill §8), declared in automation.framework.profile or
//                                        detected per §8.0 rule 2 (existing §8.1 structure AND SHAFT in the build)
//   3. the existing project structure    inferred from the files the Automation Root already holds
//   4. the user                          anything still unresolved, ambiguous or contradictory is reported as
//                                        `missing` / `conflicts` and the plan is not ready
//
// The result is an Automation Placement Plan. It is read-only: nothing is written here. A plan is approved by a
// named person (`approvePlacementPlan`), which binds a fingerprint of its exact file list, the Automation Root and
// its identity; `verifyApprovedPlan` is what `cli.js check-write --plan` uses so only approved, still-new paths
// pass, and only then through the unchanged add-only gate (automationWrite.js).
//
// Framework detection uses build manifests and framework config files (mcp/stack_docs/detectStack), never a
// directory name alone. Detection describes what exists; it is not a claim that the platform can generate or
// execute code for that framework (`support` in the plan says what the platform actually provides).

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { detectStack } = require('../mcp/stack_docs/detectStack');
const { FRAMEWORK_BY_DEPENDENCY } = require('../mcp/stack_docs/detectProject');
const { planAddOnlyWrites, unsafePathReason } = require('./automationWrite');
const { PLACEMENT_KINDS } = require('../platform_paths/projectConfig');

const PLAN_SCHEMA = 'automation-placement-plan/1';

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'target', 'build', 'dist', 'out', 'bin', 'obj', '.gradle', '.idea', '.vscode', '.claude',
  'allure-results', 'allure-report', 'extent-reports', 'test-results', 'playwright-report', 'execution-summary',
  'coverage', '__pycache__', '.venv', 'venv', '.pytest_cache', '.mvn', '.next', '.cache',
]);
const MAX_DEPTH = 14;
const MAX_FILES = 25000;

const LANG_BY_EXT = Object.freeze({
  '.java': 'java', '.kt': 'kotlin', '.ts': 'typescript', '.tsx': 'typescript', '.js': 'javascript', '.mjs': 'javascript',
  '.cjs': 'javascript', '.py': 'python', '.cs': 'csharp', '.rb': 'ruby', '.go': 'go',
});
const EXTS_BY_LANG = Object.freeze({
  java: ['.java'], kotlin: ['.kt'], typescript: ['.ts', '.tsx'], javascript: ['.js', '.mjs', '.cjs'], python: ['.py'],
  csharp: ['.cs'], ruby: ['.rb'], go: ['.go'],
});
const DATA_EXTS = new Set(['.json', '.csv', '.yaml', '.yml', '.xlsx', '.properties']);
const DATA_DIR = /^(test-?data|testdatafiles|data|fixtures|resources)$/i;
const SHARED_DIR = /^(utilities|utils|util|helpers?|support|common|base|core|fixtures|drive_factory|driver|drivers|generic_classes)$/i;

const BUILD_FILES = [
  ['pom.xml', 'maven'], ['build.gradle', 'gradle'], ['build.gradle.kts', 'gradle'], ['package.json', 'npm'],
  ['pyproject.toml', 'python'], ['requirements.txt', 'python'], ['setup.py', 'python'], ['go.mod', 'go'], ['Gemfile', 'bundler'],
];

// ------------------------------------------------------------------------------------------------- helpers

const posix = (p) => String(p).split(path.sep).join('/').replace(/\\/g, '/');
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (s) => String(s || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
const pascal = (s) => words(s).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
const kebab = (s) => words(s).map((w) => w.toLowerCase()).join('-');
const count = (arr) => arr.reduce((m, k) => m.set(k, (m.get(k) || 0) + 1), new Map());
const dominant = (arr) => { let best = null; let n = 0; for (const [k, v] of count(arr)) if (v > n) { best = k; n = v; } return best; };

function walk(root, fsImpl) {
  const files = [];
  const dirs = [];
  let truncated = false;
  const visit = (abs, rel, depth) => {
    if (depth > MAX_DEPTH || truncated) return;
    let entries = [];
    try { entries = fsImpl.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isSymbolicLink && e.isSymbolicLink()) continue; // never follow a link out of the root
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        dirs.push(r);
        visit(path.join(abs, e.name), r, depth + 1);
      } else if (e.isFile()) {
        if (files.length >= MAX_FILES) { truncated = true; return; }
        files.push(r);
      }
    }
  };
  visit(root, '', 0);
  return { files, dirs, truncated };
}

/** Classifies one code file as page / locator / test, or null. Name-based only within a detected language. */
function kindOf(rel) {
  const ext = path.extname(rel).toLowerCase();
  if (!LANG_BY_EXT[ext]) return null;
  const base = path.basename(rel, path.extname(rel));
  const lang = LANG_BY_EXT[ext];
  const segs = rel.toLowerCase().split('/');
  if (lang === 'typescript' || lang === 'javascript') {
    if (/\.(spec|test)$/i.test(base)) return { kind: 'test', suffix: base.match(/(\.(spec|test))$/i)[1], stem: base.replace(/\.(spec|test)$/i, '') };
  } else if (lang === 'python') {
    if (/^test_/i.test(base)) return { kind: 'test', prefix: 'test_', suffix: '', stem: base.slice(5) };
    if (/_test$/i.test(base)) return { kind: 'test', suffix: '_test', stem: base.slice(0, -5) };
  } else {
    const m = base.match(/(_tcs?|_tests?|tests?)$/i);
    if (m && segs.some((s) => s === 'test' || s === 'tests')) return { kind: 'test', suffix: m[1], stem: base.slice(0, -m[1].length) };
  }
  let m = base.match(/([_.-]?locators?)$/i);
  if (m && base.length > m[1].length) return { kind: 'locator', suffix: m[1], stem: base.slice(0, -m[1].length) };
  m = base.match(/([_.-]?page)$/i);
  if (m && base.length > m[1].length) return { kind: 'page', suffix: m[1], stem: base.slice(0, -m[1].length) };
  return null;
}

function commonDir(dirs) {
  if (!dirs.length) return '';
  const split = dirs.map((d) => (d ? d.split('/') : []));
  const out = [];
  for (let i = 0; ; i += 1) {
    const seg = split[0][i];
    if (seg === undefined || split.some((s) => s[i] !== seg)) break;
    out.push(seg);
  }
  return out.join('/');
}

// ------------------------------------------------------------------------------------------------- discovery

/**
 * Inspects an Automation Root and reports what it IS. Read-only; never writes.
 * @param {string} root absolute path of a resolved, identity-checked Automation Root
 * @returns {object} structure description (see README §Placement)
 */
function discoverStructure(root, opts = {}) {
  const fsImpl = opts.fs || fs;
  const abs = path.resolve(root);
  const { files, dirs, truncated } = walk(abs, fsImpl);
  const fileSet = new Set(files);
  const dirSet = new Set(dirs);

  let stack = { ecosystems: [], frameworks: [], dependencies: [], configs: [] };
  try { stack = detectStack(abs, { materialOnly: false, maxDepth: 4 }); } catch { /* unreadable manifest: nothing detected */ }
  // Frameworks declared by a dependency in a build manifest are the strong evidence; a framework config file is
  // also accepted for reporting. A directory name alone never establishes a framework.
  const dependencyFrameworks = new Set();
  for (const spec of FRAMEWORK_BY_DEPENDENCY) {
    if (stack.dependencies.some((d) => spec.match.test(d.library) || spec.match.test(`${d.group || ''}:${d.library}`))) dependencyFrameworks.add(spec.framework);
  }
  const frameworks = new Set([...stack.frameworks, ...dependencyFrameworks]);
  const buildFiles = BUILD_FILES.filter(([f]) => fileSet.has(f)).map(([file, system]) => ({ file, system }));

  const codeFiles = files.filter((f) => LANG_BY_EXT[path.extname(f).toLowerCase()]);
  const language = dominant(codeFiles.map((f) => LANG_BY_EXT[path.extname(f).toLowerCase()])) || null;

  const byKind = { page: [], locator: [], test: [] };
  for (const f of codeFiles) {
    if (language && LANG_BY_EXT[path.extname(f).toLowerCase()] !== language) continue;
    const k = kindOf(f);
    if (k) byKind[k.kind].push({ path: f, ...k });
  }

  const kinds = {};
  for (const [kind, list] of Object.entries(byKind)) {
    if (!list.length) { kinds[kind] = null; continue; }
    const root = commonDir(list.map((x) => path.posix.dirname(x.path)).map((d) => (d === '.' ? '' : d)));
    const stems = list.map((x) => x.stem);
    const pascalCase = stems.filter((s) => /^[A-Z]/.test(s)).length >= stems.length / 2;
    const nested = list.filter((x) => path.posix.dirname(x.path) !== (root || '.')).length > list.length / 2;
    kinds[kind] = {
      root,
      count: list.length,
      suffix: dominant(list.map((x) => x.suffix)),
      prefix: dominant(list.map((x) => x.prefix || '')) || '',
      ext: dominant(list.map((x) => path.extname(x.path))),
      nameCase: pascalCase ? 'Pascal' : 'kebab',
      nested,
      children: [...new Set(list.map((x) => x.path.slice(root ? root.length + 1 : 0).split('/')).filter((s) => s.length > 1).map((s) => s[0]))].sort(),
      samples: list.slice(0, 5).map((x) => x.path),
    };
  }

  // Test data: data files under a conventional data directory, grouped by that directory.
  const dataDirs = new Map();
  for (const f of files) {
    if (!DATA_EXTS.has(path.extname(f).toLowerCase())) continue;
    const segs = f.split('/');
    const i = segs.slice(0, -1).map((s, idx) => (DATA_DIR.test(s) ? idx : -1)).filter((x) => x >= 0).pop();
    if (i === undefined || !segs.slice(0, i + 1).some((s) => /test|spec|e2e/i.test(s))) continue;
    const dir = segs.slice(0, i + 1).join('/');
    const e = dataDirs.get(dir) || { dir, count: 0, exts: [], nested: 0 };
    e.count += 1; e.exts.push(path.extname(f).toLowerCase()); if (segs.length > i + 2) e.nested += 1;
    dataDirs.set(dir, e);
  }
  const testData = [...dataDirs.values()].map((e) => ({ dir: e.dir, count: e.count, ext: dominant(e.exts), nested: e.nested > e.count / 2 }))
    .sort((a, b) => b.count - a.count);

  const shared = dirs.filter((d) => SHARED_DIR.test(d.split('/').pop()))
    .map((d) => ({ dir: d, files: codeFiles.filter((f) => f.startsWith(`${d}/`)).length }))
    .filter((d) => d.files > 0 && !dirs.some((o) => o !== d.dir && d.dir.startsWith(`${o}/`) && SHARED_DIR.test(o.split('/').pop())));

  const srcDirs = ['src/main/java', 'src/main/kotlin', 'src', 'lib', 'pages'].filter((d) => dirSet.has(d));
  const testDirs = ['src/test/java', 'src/test/kotlin', 'tests', 'test', 'e2e', 'cypress', 'specs'].filter((d) => dirSet.has(d));

  return {
    root: posix(abs),
    empty: codeFiles.length === 0,
    language,
    languages: [...count(codeFiles.map((f) => LANG_BY_EXT[path.extname(f).toLowerCase()]))].map(([l, n]) => ({ language: l, files: n })),
    buildSystem: buildFiles.length ? buildFiles[0].system : null,
    buildFiles,
    frameworks: [...frameworks].sort(),
    dependencyFrameworks: [...dependencyFrameworks].sort(),
    frameworkEvidence: [...stack.configs.map((c) => `${c.framework}: ${c.path}`), ...stack.sources.map((s) => `manifest: ${s}`)],
    sourceDirs: srcDirs,
    testDirs,
    kinds,
    testData,
    shared,
    truncated,
    _tree: { files: fileSet, dirs: dirSet },
  };
}

// ------------------------------------------------------------------------------------------------- standards

const PROFILES = Object.freeze({
  'shaft-java-ui': Object.freeze({
    reference: 'automation-skill §8 (Java/SHAFT UI profile)',
    language: 'java',
    framework: 'SHAFT',
    areaPattern: /Pages$/,
    areaRoot: 'src/main/java',
    templates: Object.freeze({
      page: 'src/main/java/{appArea}/{modulePath}/{Name}_Page.java',
      locator: 'src/main/java/{appArea}/{modulePath}/{Name}_Locators.java',
      test: 'src/test/java/{appArea}/{modulePath}/{Name}_{App}_TC.java',
      testData: 'src/test/resources/{module}/{name}.json',
      helper: 'src/test/java/utilities/{Name}.java',
    }),
    moduleBase: Object.freeze({ page: 'src/main/java/{appArea}', locator: 'src/main/java/{appArea}', test: 'src/test/java/{appArea}' }),
    sharedDirs: ['src/main/java/Drive_Factory', 'src/main/java/Generic_Classes', 'src/main/java/utilities', 'src/test/java/utilities'],
  }),
});

/** Which approved framework standard applies, and why. Declared wins; detection needs structure AND build evidence. */
function applicableProfile(project, discovery) {
  const declared = project && project.framework && project.framework.profile;
  if (declared && PROFILES[declared]) return { id: declared, how: 'declared (automation.framework.profile)' };
  const t = discovery._tree;
  const hasAreas = [...t.dirs].some((d) => /^src\/main\/java\/[^/]+Pages$/.test(d));
  if (hasAreas && t.dirs.has('src/main/java/Drive_Factory') && discovery.dependencyFrameworks.includes('SHAFT') && discovery.language === 'java') {
    return { id: 'shaft-java-ui', how: 'detected (§8.0 rule 2: existing §8.1 structure under src/main/java, Java code, and SHAFT as a build-manifest dependency)' };
  }
  return null;
}

/** A template inferred from the existing structure for one kind, or null. */
function inferredTemplate(kind, discovery) {
  if (kind === 'testData') {
    const d = discovery.testData[0];
    if (!d) return null;
    return { template: `${d.dir}/${d.nested ? '{module}/' : ''}{Name}${d.ext}`, base: d.dir };
  }
  if (kind === 'helper') return null; // a helper's home is never guessed from naming; config, standard, or the user
  const k = discovery.kinds[kind];
  if (!k) return null;
  const name = k.nameCase === 'Pascal' ? '{Name}' : '{name}';
  const sub = k.nested ? '{appArea}/{modulePath}/' : '';
  return { template: `${k.root ? `${k.root}/` : ''}${sub}${k.prefix}${name}${k.suffix}${k.ext}`, base: k.root, nested: k.nested, children: k.children };
}

// ------------------------------------------------------------------------------------------------- module / area

/** Existing directories under `base` whose name equals the module (normalized). */
function moduleDirCandidates(tree, base, moduleName) {
  const n = norm(moduleName);
  if (!n) return [];
  const prefix = base ? `${base}/` : '';
  return [...tree.dirs].filter((d) => d.startsWith(prefix) && norm(d.split('/').pop()) === n).map((d) => d.slice(prefix.length)).sort();
}

function resolveAppArea(tree, areaRoot, app, pattern) {
  const prefix = areaRoot ? `${areaRoot}/` : '';
  const areas = [...tree.dirs].filter((d) => d.startsWith(prefix) && !d.slice(prefix.length).includes('/')).map((d) => d.slice(prefix.length))
    .filter((a) => !pattern || pattern.test(a));
  if (!app) return { area: null, areas, reason: areas.length ? 'target application not given' : null };
  const hits = areas.filter((a) => norm(a) === norm(app) || norm(a).startsWith(norm(app)));
  if (hits.length === 1) return { area: hits[0], areas };
  return { area: null, areas, reason: hits.length ? `"${app}" matches several areas (${hits.join(', ')})` : `no existing area for application "${app}"` };
}

// ------------------------------------------------------------------------------------------------- the plan

function render(template, tokens) {
  return template.replace(/\{([A-Za-z]+)\}/g, (_, t) => (tokens[t] === undefined || tokens[t] === null ? `{${t}}` : tokens[t]))
    .split('/').filter(Boolean).join('/');
}

function parseAssets(spec, defaults) {
  if (!spec || !spec.length) return defaults;
  return spec.map((a) => {
    const [kind, ...rest] = String(a).split(':');
    return { kind: kind.trim(), name: rest.join(':').trim() };
  });
}

/**
 * Builds the Automation Placement Plan. Pure with respect to the filesystem except for reading the root.
 *
 * @param {object} args
 * @param {string} args.root          resolved Automation Root (requireAutomationRoot().root)
 * @param {string|null} args.rootId   its identity (requireAutomationRoot().rootId)
 * @param {object} args.project       roots.project (projectConfig.readProjectConfig)
 * @param {string} args.module        module slug
 * @param {string} [args.app]         target application (e.g. "Admin", "Portal", "storefront")
 * @param {string} [args.modulePath]  explicit module sub-path, overriding detection
 * @param {string} [args.name]        base name for the module's new files (default: Pascal module name)
 * @param {string[]} [args.assets]    ["page:CreateAgency", "test:CreateAgency", ...]; default page, locator, test, testData
 */
function buildPlacementPlan(args) {
  const { root, rootId = null, project = {}, module: moduleSlug, app = null } = args;
  if (!moduleSlug) throw Object.assign(new Error('A module is required to plan placement.'), { code: 'INVALID_ARGUMENT' });
  const discovery = args.discovery || discoverStructure(root, { fs: args.fs });
  const tree = discovery._tree;
  const missing = [];
  const conflicts = [];
  const deviations = [];

  // --- framework, language, standards
  const declared = project.framework || null;
  const profile = applicableProfile(project, discovery);
  const P = profile && PROFILES[profile.id];
  if (declared && declared.language && discovery.language && norm(declared.language) !== norm(discovery.language)) {
    conflicts.push(`Declared language "${declared.language}" (automation.framework.language) but the Automation Root's code is ${discovery.language}.`);
  }
  if (declared && declared.id && discovery.frameworks.length && !discovery.frameworks.some((f) => norm(f).includes(norm(declared.id)) || norm(declared.id).includes(norm(f)))) {
    conflicts.push(`Declared framework "${declared.id}" (automation.framework.id) is not found in the build/config evidence (${discovery.frameworks.join(', ')}).`);
  }
  if (P) {
    if (discovery.language && discovery.language !== P.language) conflicts.push(`Profile ${profile.id} is ${P.language}, but the Automation Root's code is ${discovery.language}.`);
    if (discovery.frameworks.length && !discovery.frameworks.includes(P.framework)) conflicts.push(`Profile ${profile.id} requires ${P.framework}, but the build/config evidence shows ${discovery.frameworks.join(', ')}.`);
  }
  if (!discovery.frameworks.length && !(declared && declared.id)) missing.push('Automation framework: none declared (automation.framework) and none found in a build manifest or framework config file.');
  const language = discovery.language || (declared && declared.language) || (P && P.language) || null;
  if (!language) missing.push('Programming language: no existing code and none declared.');

  // --- the project's standards file: authoritative for coding conventions. Declared means it must exist; its digest
  // is bound into the plan, so an approval does not survive a change to the standards it was given under. A configured
  // placement override must be stated in it, so configuration and standards cannot silently disagree.
  const config = project.placement || {};
  const standards = readStandards(project, args.fs);
  if (standards.declared && !standards.exists) missing.push(`Standards file ${standards.path} is declared (automation.framework.standards) but does not exist.`);
  if (standards.exists) {
    for (const [kind, tpl] of Object.entries(config)) {
      if (tpl && !standards.text.includes('`' + tpl + '`')) {
        conflicts.push(`automation.placement.${kind} (${tpl}) is not stated in the standards file ${standards.path} — configuration and standards must agree (state it there as \`${tpl}\`).`);
      }
    }
  }

  // --- tokens
  const assetName = args.name || pascal(moduleSlug);
  const tokens = { module: kebab(moduleSlug), Module: pascal(moduleSlug), app: app ? kebab(app) : null, App: app ? pascal(app) : null, appArea: null, modulePath: null };

  // --- the rule per kind
  const overrides = [];
  const kindsWanted = parseAssets(args.assets, [
    { kind: 'page', name: assetName }, { kind: 'locator', name: assetName }, { kind: 'test', name: assetName }, { kind: 'testData', name: assetName },
  ]);
  const files = [];
  const seen = new Set();
  for (const { kind, name } of kindsWanted) {
    if (!PLACEMENT_KINDS.includes(kind)) { missing.push(`Unknown asset kind "${kind}" (${PLACEMENT_KINDS.join(', ')}).`); continue; }
    if (!name) { missing.push(`Asset ${kind} has no name.`); continue; }
    const inferred = inferredTemplate(kind, discovery);
    let rule = null;
    if (Object.prototype.hasOwnProperty.call(config, kind)) {
      if (config[kind] === null) { if (args.assets && args.assets.length) missing.push(`"${kind}" is marked not used by this project (automation.placement.${kind}: null).`); continue; }
      rule = { template: config[kind], source: 'project-configuration (automation.placement)' };
      if (P && P.templates[kind] && P.templates[kind] !== config[kind]) overrides.push({ kind, standard: P.templates[kind], configured: config[kind], profile: profile.id });
    } else if (P && P.templates[kind]) {
      rule = { template: P.templates[kind], source: `framework-standard: ${profile.id} — ${P.reference}` };
    } else if (inferred) {
      rule = { template: inferred.template, source: 'existing-structure' };
    }
    if (!rule) {
      if (kind === 'locator' && !(args.assets && args.assets.length)) continue; // locators are optional unless a standard or request says otherwise
      missing.push(`No placement for ${kind}: not configured, no applicable framework standard, and no existing ${kind} files to follow — ask the user where ${kind} files belong.`);
      continue;
    }
    if (rule.source !== 'existing-structure' && inferred && inferred.template !== rule.template) {
      deviations.push(`${kind}: the ${labelOf(rule.source)} places it at ${rule.template}; existing files follow ${inferred.template}. The existing files are left as they are.`);
    } else if (rule.source !== 'existing-structure' && !inferred && (kind === 'locator' || kind === 'page' || kind === 'test')) {
      deviations.push(`${kind}: no existing ${kind} files follow the ${labelOf(rule.source)}; new files follow ${rule.template}.`);
    }
    const ext = path.extname(rule.template).toLowerCase();
    if (kind !== 'testData' && language && EXTS_BY_LANG[language] && ext && !EXTS_BY_LANG[language].includes(ext)) {
      conflicts.push(`${kind} placement ${rule.template} (${rule.source}) has extension ${ext}, but the project language is ${language}.`);
    }

    // appArea and modulePath — resolved per kind against the existing tree, never invented silently.
    const t = { ...tokens, Name: pascal(name), name: kebab(name) };
    if (rule.template.includes('{appArea}')) {
      // Standard and configured templates resolve the area strictly, under the directory the template names before
      // {appArea}; only an INFERRED template may have no application layer.
      const strict = rule.source !== 'existing-structure';
      const fromStandard = rule.source.startsWith('framework');
      const areaRoot = fromStandard ? P.areaRoot : strict ? render(rule.template.split('/{appArea}')[0], t) : (inferred && inferred.base) || '';
      const r = resolveAppArea(tree, areaRoot, app, fromStandard ? P.areaPattern : null);
      if (r.area) t.appArea = r.area;
      else if (strict) { missing.push(`${kind}: application area — ${r.reason}${r.areas.length ? `; existing areas: ${r.areas.join(', ')}` : ''}. Name the target application (or confirm a new area).`); }
      else t.appArea = ''; // a generic project with no application layer
    }
    if (rule.template.includes('{modulePath}')) {
      if (args.modulePath) {
        t.modulePath = String(args.modulePath).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      } else {
        const baseTpl = (P && rule.source.startsWith('framework') && P.moduleBase[kind]) || rule.template.split('/{modulePath}')[0];
        const base = render(baseTpl, t);
        if (base.includes('{')) { /* unresolved area already reported */ } else {
          const c = moduleDirCandidates(tree, base, moduleSlug);
          if (c.length === 1) t.modulePath = c[0];
          else if (c.length > 1) missing.push(`${kind}: module "${moduleSlug}" matches several existing directories under ${base || '(root)'}: ${c.join(', ')} — choose one (--module-path).`);
          else t.modulePath = (inferred && !inferred.nested && rule.source === 'existing-structure') ? '' : (discovery.kinds[kind] && discovery.kinds[kind].nameCase === 'kebab' ? tokens.module : tokens.Module);
        }
      }
    }
    const rel = render(rule.template, t);
    if (/\{[A-Za-z]+\}/.test(rel)) { if (!missing.some((m) => m.startsWith(`${kind}:`))) missing.push(`${kind}: unresolved token(s) in ${rel}.`); continue; }
    const key = rel.toLowerCase();
    if (seen.has(key)) { conflicts.push(`Two assets resolve to the same path ${rel}.`); continue; }
    seen.add(key);
    const unsafe = unsafePathReason(rel);
    files.push({ kind, name, path: rel, source: rule.source, template: rule.template, newDirectory: !tree.dirs.has(path.posix.dirname(rel)) && path.posix.dirname(rel) !== '.', unsafe });
  }

  // --- add-only gate verdict for every proposed file (out-of-root, unsafe, existing)
  const gate = planAddOnlyWrites(root, files.map((f) => f.path), { fs: args.fs });
  for (const f of files) {
    const refused = gate.refused.find((r) => r.path === f.path);
    f.status = refused ? (/already exists/.test(refused.reason) ? 'exists' : 'refused') : 'new';
    if (refused) f.reason = refused.reason;
    delete f.unsafe;
  }

  // --- existing files in the module's directories (reuse candidates) and shared dependencies
  const moduleDirs = [...new Set(files.filter((f) => ['page', 'locator', 'test'].includes(f.kind)).map((f) => path.posix.dirname(f.path)))].filter((d) => tree.dirs.has(d));
  const existingModuleFiles = [...tree.files].filter((f) => moduleDirs.includes(path.posix.dirname(f))).sort();
  const shared = (P ? P.sharedDirs.filter((d) => tree.dirs.has(d)).map((dir) => ({ dir, files: [...tree.files].filter((f) => f.startsWith(`${dir}/`)).length })) : discovery.shared)
    .map((s) => ({ ...s, use: 'reuse unmodified; a needed change is a proposal (Decision Report / Stage 5H), never an edit' }));

  const blockers = files.filter((f) => f.status !== 'new').map((f) => `${f.path}: ${f.reason}`);
  const plan = {
    schema: PLAN_SCHEMA,
    generatedAt: new Date().toISOString(),
    automationRoot: posix(root),
    automationRootId: rootId,
    detected: {
      language: discovery.language, languages: discovery.languages, frameworks: discovery.frameworks, dependencyFrameworks: discovery.dependencyFrameworks, frameworkEvidence: discovery.frameworkEvidence,
      buildSystem: discovery.buildSystem, sourceDirs: discovery.sourceDirs, testDirs: discovery.testDirs, emptyProject: discovery.empty,
    },
    standards: {
      declaredFramework: declared,
      profile: profile ? { id: profile.id, how: profile.how, reference: P.reference } : null,
      standardsFile: standards.declared ? { path: standards.path, exists: standards.exists, sha256: standards.sha256, authority: 'coding conventions (automation-skill §6.0, §34.5)' } : null,
      configuredPlacement: Object.keys(config).length ? config : null,
      overrides,
      precedence: ['project-configuration (automation.placement)', 'framework-standard (profile)', 'existing-structure', 'user clarification'],
    },
    support: profile
      ? `Generation profile ${profile.id} is defined by the platform (${P.reference}).`
      : 'No platform generation profile applies: this plan places files only. Code is written to the project\'s own standards; the platform claims no framework-specific generation or execution integration.',
    module: moduleSlug,
    targetApplication: app,
    modulePath: args.modulePath || null,
    files,
    existingModuleFiles,
    shared,
    missing,
    conflicts,
    deviations,
    blockers,
  };
  plan.ready = !missing.length && !conflicts.length && !blockers.length && files.length > 0;
  plan.fingerprint = fingerprintOf(plan);
  plan.approval = null;
  return plan;
}

function fingerprintOf(plan) {
  const canon = JSON.stringify({
    schema: plan.schema, root: plan.automationRoot.toLowerCase(), rootId: plan.automationRootId, module: plan.module, app: plan.targetApplication,
    files: plan.files.map((f) => [f.kind, f.path, f.status, f.source]),
    ready: plan.ready, missing: plan.missing, conflicts: plan.conflicts, blockers: plan.blockers,
    standards: plan.standards && plan.standards.standardsFile ? plan.standards.standardsFile.sha256 : null,
    placement: plan.standards ? plan.standards.configuredPlacement : null,
  });
  return `sha256:${crypto.createHash('sha256').update(canon).digest('hex')}`;
}

const labelOf = (source) => (source.startsWith('project') ? 'project configuration' : source.startsWith('framework') ? 'approved framework standard' : source);

class PlacementError extends Error {
  constructor(message, code) { super(message); this.name = 'PlacementError'; this.code = code; }
}

/** Records a named approval on a ready plan. Never approves a plan with missing information, conflicts or blockers. */
function approvePlacementPlan(plan, approvedBy) {
  if (!approvedBy || !String(approvedBy).trim()) throw new PlacementError('An approval needs the approver\'s name (--approved-by).', 'APPROVER_REQUIRED');
  // eslint-disable-next-line global-require
  const problem = require('../run_manager/approverIdentity').approverProblem(approvedBy);
  if (problem) throw new PlacementError(`Approval refused: ${problem}. A Placement Plan is approved by a named person.`, 'INVALID_APPROVER');
  if (!plan || plan.schema !== PLAN_SCHEMA) throw new PlacementError('Not an Automation Placement Plan.', 'PLAN_INVALID');
  if (plan.fingerprint !== fingerprintOf(plan)) throw new PlacementError('The plan was edited after it was generated (fingerprint mismatch). Regenerate it.', 'PLAN_TAMPERED');
  if (!plan.ready) throw new PlacementError(`The plan is not ready: ${[...plan.missing, ...plan.conflicts, ...plan.blockers].join(' | ')}`, 'PLAN_NOT_READY');
  return { ...plan, approval: { approvedBy: String(approvedBy).trim(), approvedAt: new Date().toISOString(), fingerprint: plan.fingerprint } };
}

/**
 * Verifies that `paths` may be created under an approved plan, against the CURRENT root and identity.
 * @returns {{ok: boolean, refused: Array<{path: string, reason: string}>}}
 */
function verifyApprovedPlan(plan, current, paths) {
  const fail = (reason) => ({ ok: false, refused: paths.map((p) => ({ path: p, reason })) });
  if (!plan || plan.schema !== PLAN_SCHEMA) return fail('no valid Automation Placement Plan');
  if (!plan.approval || plan.approval.fingerprint !== plan.fingerprint) return fail('the Automation Placement Plan is not approved');
  if (fingerprintOf(plan) !== plan.fingerprint) return fail('the Automation Placement Plan was edited after approval');
  if (posix(current.root).toLowerCase() !== String(plan.automationRoot).toLowerCase()) return fail(`the plan was approved for ${plan.automationRoot}, not ${posix(current.root)}`);
  if ((plan.automationRootId || null) !== (current.rootId || null)) return fail(`the plan was approved for Automation Root identity ${plan.automationRootId}, not ${current.rootId}`);
  // The standards the plan was approved under must still be the standards in force (fail closed when the caller
  // cannot say which standards are in force but the plan was bound to some).
  const approvedStandards = plan.standards && plan.standards.standardsFile ? plan.standards.standardsFile.sha256 : null;
  if (approvedStandards && approvedStandards !== (current.standardsSha256 || null)) return fail('the project standards file changed since the plan was approved — regenerate and re-approve the plan');
  const approved = new Set(plan.files.filter((f) => f.status === 'new').map((f) => f.path.toLowerCase()));
  const refused = paths.filter((p) => !approved.has(String(p).replace(/\\/g, '/').toLowerCase()))
    .map((p) => ({ path: p, reason: 'not a new file in the approved Automation Placement Plan' }));
  return { ok: refused.length === 0, refused };
}

/** The project's standards file: declared? exists? content and digest. */
function readStandards(project, fsImpl = fs) {
  const p = project && project.standardsPath;
  if (!p) return { declared: false, exists: false, path: null, text: '', sha256: null };
  let text = null;
  try { text = fsImpl.readFileSync(p, 'utf8'); } catch { /* absent */ }
  if (text === null) return { declared: true, exists: false, path: posix(p), text: '', sha256: null };
  return { declared: true, exists: true, path: posix(p), text, sha256: `sha256:${crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex')}` };
}

// ------------------------------------------------------------------------------------------------- authorization
//
// Every entry point that can CREATE an automation source file inside the Automation Root (cli check-write,
// writeAddOnly, a Target Write Plan, a Stage 5H patch that adds a file, and the Claude Code write-guard hook)
// authorizes through authorizeNewAutomationFiles(). A plan counts only when it is stored where plans live —
// <dataRoot>/runs/<run>/metadata/AutomationPlacementPlan*.json — and is approved for the current root, identity and
// standards.

const PLAN_FILE = /^AutomationPlacementPlan[A-Za-z0-9_.-]*\.json$/;

/** Why `file` is not a valid place for a Placement Plan, or null. */
function planLocationProblem(dataRoot, file) {
  const rel = path.relative(path.resolve(dataRoot), path.resolve(file)).split(path.sep).join('/');
  const segs = rel.split('/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || segs.length !== 4 || segs[0] !== 'runs' || segs[2] !== 'metadata' || !PLAN_FILE.test(segs[3])) {
    return `a Placement Plan lives at <dataRoot>/runs/<run>/metadata/AutomationPlacementPlan*.json (got ${posix(file)})`;
  }
  return null;
}

/** Approved plans in one run folder, or in every run under the data root. Unreadable files are skipped. */
function approvedPlans({ dataRoot, runDir = null, fs: fsImpl = fs } = {}) {
  const runDirs = runDir ? [runDir] : (() => {
    try { return fsImpl.readdirSync(path.join(dataRoot, 'runs'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dataRoot, 'runs', e.name)); } catch { return []; }
  })();
  const out = [];
  for (const d of runDirs) {
    let names = [];
    try { names = fsImpl.readdirSync(path.join(d, 'metadata')).filter((n) => PLAN_FILE.test(n)); } catch { continue; }
    for (const n of names) {
      try {
        const plan = JSON.parse(fsImpl.readFileSync(path.join(d, 'metadata', n), 'utf8'));
        if (plan && plan.schema === PLAN_SCHEMA && plan.approval) out.push({ file: posix(path.join(d, 'metadata', n)), plan });
      } catch { /* not a plan */ }
    }
  }
  return out;
}

/**
 * May these NEW files (relative to the Automation Root) be created? Each must be a new file of an approved plan for
 * the current root, identity and standards. `current` = { root, rootId, standardsSha256 } (see currentBinding()).
 * @returns {{ok: boolean, refused: Array<{path: string, reason: string}>, plans: string[]}}
 */
function authorizeNewAutomationFiles({ current, relPaths, plans }) {
  const refused = [];
  const used = new Set();
  for (const rel of relPaths) {
    const hit = plans.find((p) => verifyApprovedPlan(p.plan, current, [rel]).ok);
    if (hit) { used.add(hit.file); continue; }
    const why = plans.length ? plans.map((p) => verifyApprovedPlan(p.plan, current, [rel]).refused[0].reason).filter((v, i, a) => a.indexOf(v) === i).join('; ') : 'no approved Automation Placement Plan exists';
    refused.push({ path: String(rel), reason: `creating a new automation file needs an approved Automation Placement Plan that lists it (${why})` });
  }
  return { ok: refused.length === 0, refused, plans: [...used] };
}

/** The current binding a plan is checked against: the gated Automation Root, its identity, and the standards digest. */
function currentBinding(gate, project) {
  return { root: gate.root, rootId: gate.rootId || null, standardsSha256: readStandards(project || gate.project || {}).sha256 };
}

/**
 * Read-only lookup for Stages 5A/5H: the existing files for a module, found with the same rules as placement.
 * Never proposes or writes anything.
 */
function locateModuleFiles(args) {
  const plan = buildPlacementPlan({ ...args, assets: ['page:Locate', 'test:Locate'] });
  const discovery = args.discovery || null;
  const dirs = [...new Set(plan.files.map((f) => path.posix.dirname(f.path)))];
  const tree = (discovery || discoverStructure(args.root, { fs: args.fs }))._tree;
  const found = [...tree.files].filter((f) => dirs.includes(path.posix.dirname(f))).sort();
  const tests = found.filter((f) => (kindOf(f) || {}).kind === 'test');
  return {
    automationRoot: plan.automationRoot,
    module: plan.module,
    targetApplication: plan.targetApplication,
    directories: dirs.filter((d) => tree.dirs.has(d)),
    tests,
    files: found,
    missing: plan.missing,
    conflicts: plan.conflicts,
  };
}

/**
 * The Automation Root through the existing central gate (platform_paths requireAutomationRoot): configured,
 * valid, identity-verified. intent 'write' for placement planning and approval (an unrecorded root is refused),
 * 'read' for discovery and locating files (Stages 5A/5H). Never falls back to any path.
 */
function placementRoot({ roots, intent = 'write', automationProjectRoot } = {}) {
  // eslint-disable-next-line global-require
  const { requireAutomationRoot, resolveRoots } = require('../platform_paths/paths');
  const r = roots || resolveRoots(automationProjectRoot ? { automationProjectRoot } : {});
  const gate = requireAutomationRoot({ roots: r, intent });
  return { ...gate, project: r.project || {} };
}

/** Human-readable plan, for the approval prompt and the run's AutomationPlacementPlan.md. */
function renderPlacementPlan(plan) {
  const L = [];
  L.push('# Automation Placement Plan', '');
  L.push(`| | |`, `|---|---|`);
  L.push(`| Automation Root | \`${plan.automationRoot}\` (identity \`${plan.automationRootId || 'none'}\`) |`);
  L.push(`| Language / framework | ${plan.detected.language || 'unknown'} / ${plan.detected.frameworks.join(', ') || 'none detected'} |`);
  L.push(`| Build system | ${plan.detected.buildSystem || 'none detected'} |`);
  const sf = plan.standards.standardsFile;
  L.push(`| Standards | ${plan.standards.profile ? `${plan.standards.profile.id} — ${plan.standards.profile.how}` : 'no framework profile'}${plan.standards.configuredPlacement ? '; automation.placement configured' : ''} |`);
  L.push(`| Standards file (coding conventions) | ${sf ? `\`${sf.path}\` ${sf.exists ? `(${sf.sha256.slice(0, 19)}…)` : '(MISSING)'}` : 'none declared'} |`);
  for (const o of plan.standards.overrides || []) L.push(`| Project override (${o.kind}) | \`${o.configured}\` instead of ${o.profile} \`${o.standard}\` |`);
  L.push(`| Module / application | ${plan.module} / ${plan.targetApplication || '—'} |`);
  L.push(`| Support | ${plan.support} |`);
  L.push(`| Ready for approval | ${plan.ready ? 'Yes' : 'No'} |`);
  L.push(`| Fingerprint | \`${plan.fingerprint}\` |`, '');
  L.push('## Proposed files', '', '| Kind | Path | Status | Source |', '|---|---|---|---|');
  for (const f of plan.files) L.push(`| ${f.kind} | \`${f.path}\`${f.newDirectory ? ' (new directory)' : ''} | ${f.status}${f.reason ? ` — ${f.reason}` : ''} | ${f.source} |`);
  const section = (title, items, fmt = (x) => `- ${x}`) => { L.push('', `## ${title}`, ''); if (items.length) items.forEach((x) => L.push(fmt(x))); else L.push('None.'); };
  section('Existing files in the module directories (reuse; never modified here)', plan.existingModuleFiles, (x) => `- \`${x}\``);
  section('Shared dependencies (reuse unmodified)', plan.shared, (s) => `- \`${s.dir}\` (${s.files} files)`);
  section('Missing information — ask the user', plan.missing);
  section('Conflicts — the user decides', plan.conflicts);
  section('Deviations from existing structure (reported, nothing moved)', plan.deviations);
  L.push('', `Approval: ${plan.approval ? `${plan.approval.approvedBy}, ${plan.approval.approvedAt}` : 'pending'}`);
  return `${L.join('\n')}\n`;
}

/** The plan without its internal discovery tree, as stored. */
function publicDiscovery(d) {
  const { _tree, ...rest } = d;
  return rest;
}

module.exports = {
  PLAN_SCHEMA,
  PROFILES,
  PlacementError,
  placementRoot,
  discoverStructure,
  publicDiscovery,
  applicableProfile,
  buildPlacementPlan,
  approvePlacementPlan,
  verifyApprovedPlan,
  readStandards,
  planLocationProblem,
  approvedPlans,
  authorizeNewAutomationFiles,
  currentBinding,
  locateModuleFiles,
  renderPlacementPlan,
  fingerprintOf,
  _internals: { kindOf, inferredTemplate, moduleDirCandidates, resolveAppArea, render },
};
