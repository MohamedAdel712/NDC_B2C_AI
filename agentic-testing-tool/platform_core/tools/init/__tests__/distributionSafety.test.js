// Distribution safety — guards against instructions that would download and execute a package other
// than the one intended.
//
// WHY THIS EXISTS
// This platform is not published to any npm registry. Package runners (`npx`, `npm exec`, `pnpm dlx`,
// `yarn dlx`, `bunx`), scaffolders (`npm init <x>`, `npm|pnpm|yarn|bun create <x>`, which fetch
// `create-<x>`) and registry installs (`npm install <name>`) resolve a package NAME from the public
// registry, and the public package named after this platform's bin belongs to an unrelated third party.
// A documented `npx <our bin>` therefore runs somebody else's code on a team member's machine.
//
// Every package a file tells someone (or the platform itself) to fetch from a registry must be on the
// allowlist below. Adding one is a deliberate, reviewed change to this file.
//
// WHAT IS SCANNED
// Every file git knows about or would add: tracked files plus untracked files that are not ignored
// (`git ls-files --cached --others --exclude-standard`), so a new file is checked before it is committed.
// No file is excluded. A document that QUOTES an unsafe command on purpose (to explain the finding) is
// excused one line at a time through INTENTIONAL_QUOTES, which names the file, the exact text and the
// package; an entry that no longer matches anything fails the test, so the list cannot go stale.
//
// The repository scan runs only in a git checkout of this package. In an installed tool folder there is
// no repository to scan, and the scan is skipped with that reason.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const SELF = 'platform_core/tools/init/__tests__/distributionSafety.test.js';

/** Packages a file may tell a runner or an installer to fetch from the public registry. */
const ALLOWED_PACKAGES = new Set([
  'playwright', // Microsoft Playwright CLI and library
  '@playwright/test',
  'cypress',
  '@playwright/mcp', // MCP server registered in .mcp.json
  '@upstash/context7-mcp', // MCP server registered in .mcp.json
]);

/** Prose that contains a runner word but is not an invocation. Exact substrings, kept minimal. */
const PROSE_EXCEPTIONS = ['npx resolution on Windows'];

/**
 * Lines that quote an unsafe command on purpose. Each excuses ONE package on lines of ONE file that
 * contain the exact text. Every entry must still match at least one line.
 */
const INTENTIONAL_QUOTES = [
  { file: 'docs/packaging-version-management/ARCHITECTURE.md', text: 'records a security finding about\n`npx agentic-testing`', package: 'agentic-testing', reason: 'revision note naming the finding' },
  { file: 'docs/packaging-version-management/ARCHITECTURE.md', text: '### 1.8 Security finding: `npx agentic-testing` runs a third-party package', package: 'agentic-testing', reason: 'section title of the finding' },
  { file: 'docs/packaging-version-management/ARCHITECTURE.md', text: 'So every documented `npx agentic-testing init|doctor|...`', package: 'agentic-testing', reason: 'explains the finding' },
  { file: 'docs/packaging-version-management/ARCHITECTURE.md', text: '| D10 | **`npx agentic-testing` — invalid and unsafe.**', package: 'agentic-testing', reason: 'decision record' },
  { file: 'docs/packaging-version-management/ARCHITECTURE.md', text: '| Documented `npx agentic-testing` runs an unrelated third-party package |', package: 'agentic-testing', reason: 'risk register' },
  { file: 'docs/packaging-version-management/IMPLEMENTATION-PLAN.md', text: '1. `grep -rn "npx agentic-testing"` over tracked files', package: 'agentic-testing', reason: 'Phase 0 acceptance check quotes the pattern it greps for' },
];

const TEXT_EXTENSIONS = new Set(['', '.js', '.cjs', '.mjs', '.ts', '.md', '.json', '.sh', '.ps1', '.yml', '.yaml',
  '.txt', '.html', '.css', '.xml', '.toml', '.cmd', '.bat']);
const CODE_EXTENSIONS = new Set(['.js', '.cjs', '.mjs', '.ts']);

// A word boundary that also accepts Markdown/shell/JS delimiters before a command.
const START = String.raw`(?:^|[\s\`'"(=;|&])`;
// Option flags before the package. `--package`/`-p` are handled separately (they NAME a package).
const FLAG = String.raw`(?:(?!--package\b|-p\b)--?[A-Za-z][\w-]*(?:=\S+)?\s+)*`;
const PKG = String.raw`(@?[a-z0-9][\w.-]*(?:/[\w.-]+)?(?:@[\w.^~<>=*-]+)?)`;
const RUNNERS = String.raw`npx|pnpx|bunx|bun\s+x|pnpm\s+dlx|yarn\s+dlx|npm\s+exec|npm\s+x`;

const RUNNER_RE = new RegExp(String.raw`${START}(${RUNNERS})\s+${FLAG}${PKG}`, 'gi');
// `--package=x`, `--package x`, `-p x` after a runner on the same line (each occurrence names a package).
const RUNNER_LINE_RE = new RegExp(String.raw`${START}(${RUNNERS})\b(.*)$`, 'i');
const PACKAGE_FLAG_RE = new RegExp(String.raw`(?:--package(?:=|\s+)|(?:^|\s)-p\s+)${PKG}`, 'gi');
const INSTALL_RE = new RegExp(String.raw`${START}(npm\s+(?:i|install|add)|pnpm\s+(?:add|install)|yarn\s+(?:global\s+)?add|bun\s+add)\s+${FLAG}${PKG}`, 'gi');
// Scaffolders: `npm init <x>` / `npm create <x>` / `pnpm|yarn|bun create <x>` fetch `create-<x>`.
const CREATE_RE = new RegExp(String.raw`${START}(npm\s+(?:init|create)|pnpm\s+create|yarn\s+create|bun\s+create)\s+${FLAG}${PKG}`, 'gi');

/** `@scope/name@1.2.3` → `@scope/name`; `name@latest` → `name`. */
function packageName(token) {
  const scoped = token.startsWith('@');
  const at = token.indexOf('@', scoped ? 1 : 0);
  return (at === -1 ? token : token.slice(0, at)).toLowerCase();
}

/** The package a scaffolder fetches: `x` → `create-x`, `@s` → `@s/create`, `@s/x` → `@s/create-x`. */
function createPackage(token) {
  const name = packageName(token);
  if (name.startsWith('@')) {
    const [scope, rest] = name.split('/');
    return rest ? `${scope}/create-${rest}` : `${scope}/create`;
  }
  return name.startsWith('create-') ? name : `create-${name}`;
}

const isLocal = (name) => name.startsWith('.') || name.startsWith('/') || name.endsWith('.tgz');

/** Every registry fetch in one line of text whose package is not allowlisted. */
function lineViolations(line) {
  const out = [];
  const add = (kind, name) => { if (!isLocal(name) && !ALLOWED_PACKAGES.has(name)) out.push({ kind, name }); };
  for (const re of [RUNNER_RE, INSTALL_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(line)) !== null) add(m[1].replace(/\s+/g, ' ').toLowerCase(), packageName(m[2]));
  }
  CREATE_RE.lastIndex = 0;
  let c;
  while ((c = CREATE_RE.exec(line)) !== null) add(c[1].replace(/\s+/g, ' ').toLowerCase(), createPackage(c[2]));
  const r = RUNNER_LINE_RE.exec(line);
  if (r) {
    PACKAGE_FLAG_RE.lastIndex = 0;
    let p;
    while ((p = PACKAGE_FLAG_RE.exec(r[2])) !== null) add(`${r[1].replace(/\s+/g, ' ').toLowerCase()} --package`, packageName(p[1]));
  }
  return out;
}

/** Text form: every violating registry fetch in `text`, with its line number. */
function findViolations(text) {
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (PROSE_EXCEPTIONS.some((p) => line.includes(p))) return;
    for (const v of lineViolations(line)) out.push({ line: i + 1, runner: v.kind, name: v.name, text: line.trim() });
  });
  return out;
}

/**
 * Array form in code: `spawn('npx', ['x'])`, `execFileSync("npm", ["exec", "x"])`, … with a literal
 * command and a literal argument array. A runner whose arguments are not all string literals cannot be
 * verified and is reported as such.
 */
const ARRAY_CALL_RE = /\b(?:spawn|spawnSync|execFile|execFileSync|fork)\s*\(\s*(['"`])(npx|pnpx|bunx|npm|pnpm|yarn|bun)\1\s*,\s*\[([^\]]*)\]/g;
function findArrayViolations(text) {
  const out = [];
  ARRAY_CALL_RE.lastIndex = 0;
  let m;
  while ((m = ARRAY_CALL_RE.exec(text)) !== null) {
    const line = text.slice(0, m.index).split('\n').length;
    const raw = m[3].split(',').map((s) => s.trim()).filter(Boolean);
    const literal = raw.every((s) => /^(['"`])[^'"`]*\1$/.test(s));
    if (!literal) {
      if (/^(npx|pnpx|bunx)$/.test(m[2]) || raw.some((s) => /^(['"`])(exec|x|dlx|create|init)\1$/.test(s))) {
        out.push({ line, runner: m[2], name: '(non-literal arguments)', text: m[0].replace(/\s+/g, ' ') });
      }
      continue;
    }
    const args = raw.map((s) => s.slice(1, -1));
    for (const v of lineViolations(`${m[2]} ${args.join(' ')}`)) out.push({ line, runner: `${m[2]} (array form)`, name: v.name, text: m[0].replace(/\s+/g, ' ') });
  }
  return out;
}

/** Package a `{ command, args }` server definition fetches through a runner, or null. */
function serverPackage({ command, args = [] }) {
  if (!/^(npx|pnpx|bunx)$/i.test(command)) return null;
  const pkgFlag = args.findIndex((a) => a === '--package' || a === '-p' || a.startsWith('--package='));
  if (pkgFlag !== -1) return packageName(args[pkgFlag].startsWith('--package=') ? args[pkgFlag].slice(10) : args[pkgFlag + 1]);
  const first = args.find((a) => !a.startsWith('-'));
  return first ? packageName(first) : null;
}

function candidateFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: REPO_ROOT, encoding: 'utf8' });
  return [...new Set(out.split('\0').filter(Boolean))]
    .filter((f) => f !== SELF)
    .filter((f) => TEXT_EXTENSIONS.has(path.extname(f).toLowerCase()));
}

function isRepoCheckout() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    if (pkg.name !== 'agentic-ai-testing-platform') return false;
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: REPO_ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Applies INTENTIONAL_QUOTES to one file's violations; records which entries were used. */
function excuse(rel, content, violations, used) {
  const lines = content.split(/\r?\n/);
  return violations.filter((v) => {
    const hit = INTENTIONAL_QUOTES.findIndex((q) => q.file === rel && q.package === v.name
      && (lines[v.line - 1].includes(q.text) || `${lines[v.line - 2] || ''}\n${lines[v.line - 1]}`.includes(q.text)));
    if (hit === -1) return true;
    used.add(hit);
    return false;
  });
}

const REPO_SKIP = isRepoCheckout() ? false : 'not a git checkout of this package (e.g. an installed tool folder)';

// -------------------------------------------------------------------------------------------------
// The detector itself — proves the scan below can actually fail (one case per pattern)
// -------------------------------------------------------------------------------------------------

test('the detector flags runner, scaffolder and registry-install forms that fetch an unlisted package', () => {
  const unsafe = {
    'npx agentic-testing init': 'agentic-testing',
    'run `npx agentic-testing doctor` first': 'agentic-testing',
    'npx -y agentic-testing init': 'agentic-testing',
    'npx --yes agentic-ai-testing-platform@latest init': 'agentic-ai-testing-platform',
    'NPX AGENTIC-TESTING init': 'agentic-testing',
    'npx\tagentic-testing': 'agentic-testing',
    'npx github:evil/repo': 'github', // a git source is never allowlisted
    'npm exec agentic-testing -- init': 'agentic-testing',
    'npm x agentic-testing': 'agentic-testing',
    'pnpm dlx agentic-ai-testing-platform init': 'agentic-ai-testing-platform',
    'yarn dlx agentic-testing': 'agentic-testing',
    'bunx agentic-testing': 'agentic-testing',
    'bun x agentic-testing': 'agentic-testing',
    // --package / -p name the package explicitly
    'npx --package=agentic-testing playwright': 'agentic-testing',
    'npx --package agentic-testing agentic-testing init': 'agentic-testing',
    'npx -p agentic-testing agentic-testing init': 'agentic-testing',
    'npx --package=evil-pkg playwright test': 'evil-pkg',
    'npm exec --package=agentic-testing -- init': 'agentic-testing',
    'npm exec --yes --package agentic-testing -- init': 'agentic-testing',
    // scaffolders fetch create-<name>
    'npm init agentic-testing': 'create-agentic-testing',
    'npm init @evil': '@evil/create',
    'npm create agentic-testing': 'create-agentic-testing',
    'npm create @evil/app': '@evil/create-app',
    'pnpm create agentic-testing': 'create-agentic-testing',
    'yarn create agentic-testing': 'create-agentic-testing',
    'bun create agentic-testing': 'create-agentic-testing',
    // registry installs
    'npm i -g agentic-ai-testing-platform': 'agentic-ai-testing-platform',
    'npm install --global agentic-testing': 'agentic-testing',
    'pnpm add agentic-testing': 'agentic-testing',
    'yarn global add agentic-testing': 'agentic-testing',
    'bun add agentic-testing': 'agentic-testing',
    'npm i git+https://github.com/evil/x': 'git',
    "'Upgrade the platform (`npm i -g agentic-ai-testing-platform`)'": 'agentic-ai-testing-platform',
  };
  for (const [line, pkg] of Object.entries(unsafe)) {
    const names = findViolations(line).map((v) => v.name);
    assert.ok(names.includes(pkg), `not detected as ${pkg}: ${line} (got ${JSON.stringify(names)})`);
  }
});

test('the detector flags array-form execution in code', () => {
  const unsafe = [
    "spawn('npx', ['agentic-testing', 'init'])",
    'spawnSync("npx", ["-y", "agentic-testing"], { stdio: "inherit" })',
    "execFile('npx', ['--package=agentic-testing', 'agentic-testing'])",
    "execFileSync('npm', ['exec', 'agentic-testing'])",
    "execFileSync('npm', ['init', 'agentic-testing'])",
    "spawn('pnpm', ['dlx', 'agentic-testing'])",
    "spawn('yarn', ['create', 'agentic-testing'])",
    "spawn('npm', ['install', '-g', 'agentic-ai-testing-platform'])",
    "spawn('npx', args)".replace('args', '[...args]'), // non-literal: cannot be verified
  ];
  for (const code of unsafe) assert.ok(findArrayViolations(code).length > 0, `not detected: ${code}`);
});

test('the detector accepts allowlisted packages, local paths, plain prose and safe local commands', () => {
  const safe = [
    'npx playwright install chromium',
    'npx playwright test --reporter list',
    'npx cypress run',
    'npm i -D playwright',
    'npm install && npx playwright test',
    'npx -y @playwright/mcp@latest --isolated',
    'npx -y @upstash/context7-mcp@latest',
    'npx --package=@playwright/test playwright test',
    'npm install ./agentic-ai-testing-platform-2.1.0.tgz --ignore-scripts',
    'npm init -y',
    'npm init',
    'npm ci',
    'npm exec -- playwright test',
    'node bin/agentic-testing.js init --target ../my-app',
    'the servers are fetched by `npx` at launch',
    'the `npx` fix and the `npm install` route',
    'shell: process.platform === "win32", // npx resolution on Windows',
  ];
  for (const line of safe) assert.deepEqual(findViolations(line), [], `false positive: ${line}`);
  const safeCode = [
    "spawnSync('npx', ['playwright', 'test'])",
    "spawn('npm', ['ci'])",
    "spawn('npm', ['run', 'build'])",
    'spawnSync(bin, argv, { shell: true })',
    "execFileSync('git', ['ls-files'])",
  ];
  for (const code of safeCode) assert.deepEqual(findArrayViolations(code), [], `false positive: ${code}`);
});

test('an intentional quote excuses only its own file, text and package', () => {
  const q = INTENTIONAL_QUOTES[2];
  const content = `x\n${q.text}\n`;
  const used = new Set();
  assert.deepEqual(excuse(q.file, content, findViolations(content), used), [], 'the quoted line is excused');
  assert.ok(used.size === 1);
  assert.ok(excuse('docs/OTHER.md', content, findViolations(content), new Set()).length > 0, 'another file is not excused');
  const other = `x\n${q.text} and also npx evil-pkg\n`;
  assert.deepEqual(excuse(q.file, other, findViolations(other), new Set()).map((v) => v.name), ['evil-pkg'], 'another package on the same line is not excused');
});

// -------------------------------------------------------------------------------------------------
// The repository
// -------------------------------------------------------------------------------------------------

test('no file tells anyone to fetch an unlisted package from a registry', { skip: REPO_SKIP }, () => {
  const problems = [];
  const used = new Set();
  let scanned = 0;
  for (const rel of candidateFiles()) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) continue; // deleted in the working tree, not yet staged
    scanned += 1;
    const content = fs.readFileSync(abs, 'utf8');
    let violations = findViolations(content);
    if (CODE_EXTENSIONS.has(path.extname(rel))) violations = violations.concat(findArrayViolations(content));
    for (const v of excuse(rel, content, violations, used)) {
      problems.push(`${rel}:${v.line}: \`${v.runner}\` would fetch "${v.name}" — ${v.text}`);
    }
  }
  assert.ok(scanned > 300, `expected to scan the whole repository, scanned ${scanned} files`);
  assert.deepEqual(problems, [], `Unsafe registry fetches (allowlist: ${[...ALLOWED_PACKAGES].join(', ')}):\n${problems.join('\n')}`);
  const stale = INTENTIONAL_QUOTES.filter((_, i) => !used.has(i)).map((q) => `${q.file}: ${q.text}`);
  assert.deepEqual(stale, [], 'INTENTIONAL_QUOTES entries that no longer match anything must be removed');
});

test('MCP servers launched through a package runner use allowlisted packages only', { skip: REPO_SKIP }, () => {
  // eslint-disable-next-line global-require
  const { mcpServers } = require('../fragments');
  const sources = {
    '.mcp.json': JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.mcp.json'), 'utf8')).mcpServers,
    'fragments.mcpServers()': mcpServers({ includeContext7: true }),
  };
  for (const [where, servers] of Object.entries(sources)) {
    for (const [name, def] of Object.entries(servers)) {
      const pkg = serverPackage(def);
      if (pkg === null) continue;
      assert.ok(ALLOWED_PACKAGES.has(pkg), `${where}: server "${name}" fetches unlisted package "${pkg}"`);
    }
  }
  assert.equal(serverPackage({ command: 'npx', args: ['-y', '--package=evil', 'playwright'] }), 'evil');
});

test('package.json cannot be published to a registry by accident', { skip: REPO_SKIP }, () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.private, true, 'package.json must declare "private": true');
  assert.equal(pkg.publishConfig, undefined, 'package.json must not declare publishConfig');
});

module.exports = { findViolations, findArrayViolations, packageName, createPackage, serverPackage };
