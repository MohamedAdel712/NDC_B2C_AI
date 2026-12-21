// M-OLD1 (Revision 11.2.4 F17 / addendum §5): on an installation that has entered the Phase 4
// protocol (it has a `.upgrade/` folder), root resolution is allowed only for POSITIVELY classified
// callers. Old CLIs load this installed file before they delete anything in `upgrade`/`uninstall`, so
// refusing here stops them. This is not a security boundary: the protocol token is a public marker.
//
//   P1  new code passing { manager: { protocol: 2 } }
//   P2  a shipped entry point (ENTRY_ALLOWLIST) whose bytes match the install manifest's entryPoints
//   P3  a platform CLI (bin/agentic-testing[.js] of package "agentic-ai-testing-platform") whose
//       command, parsed exactly as every legacy CLI parses it, is read-only (doctor, roots, detect)
// Everything else — node -e, REPL, wrappers, programmatic require, modified or custom tools — is refused.
// Residuals (documented, not covered): old `init` (never loads installed code), an installation whose
// platform_core is absent mid-swap, and argv rewritten after the old CLI parsed it.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PROTOCOL = 2;
const ENTRY_ALLOWLIST = [
  // writeGuardHook.js is run by Claude Code as a hook; refused, it would allow every write (nothing to guard).
  'api_contract/cli.js', 'automation_lifecycle/cli.js', 'automation_lifecycle/writeGuardHook.js', 'execution_safety/cli.js', 'knowledge_promotion/cli.js', 'knowledge_source/cli.js',
  'mcp/stack_docs/cli.js', 'mcp/stack_docs/detectCli.js', 'module_manager/cli.js', 'observability/cli.js',
  'platform_paths/cli.js', 'report_builder/cli.js', 'run_manager/cli.js', 'run_manager/migrate.js',
  'target_write/cli.js', 'test_suite_export/cli.js',
].map((p) => `platform_core/tools/${p}`);

// Identical in every commit before Phase 4 (abdb99f … 0c0b949), verified by L0 inspection.
const LEGACY_BOOLEAN_FLAGS = new Set(['yes', 'y', 'dry-run', 'force', 'json', 'no-mcp', 'no-context7', 'allow-detached', 'purge-data', 'help', 'h', 'version', 'v']);
const READ_ONLY = new Set(['doctor', 'roots', 'detect']);

function legacyCommand(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      if (arg.startsWith('-') && arg.length === 2) { out[arg.slice(1)] = true; continue; }
      out._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (LEGACY_BOOLEAN_FLAGS.has(key)) { out[key] = true; continue; }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true; else { out[key] = next; i += 1; }
  }
  if (out.version || out.v || out.help || out.h) return '(info)';
  return out._[0] || '(info)';
}

const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
const within = (base, p) => { const r = path.relative(base, p); return r && !r.startsWith('..') && !path.isAbsolute(r); };

function classify({ toolRoot, opts = {}, main = require.main, argv = process.argv }) {
  if (opts.manager && opts.manager.protocol === PROTOCOL) return { ok: true, as: 'P1' };
  const mainFile = main && main.filename ? real(main.filename) : null;
  if (!mainFile) return { ok: false, why: 'the caller has no entry script (node -e, REPL or embedded use)' };
  const tr = real(toolRoot);
  if (tr && within(tr, mainFile)) {
    const rel = path.relative(tr, mainFile).split(path.sep).join('/');
    if (!ENTRY_ALLOWLIST.includes(rel)) return { ok: false, why: `${rel} is not a shipped entry point` };
    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(path.join(tr, '.install_manifest.json'), 'utf8')); } catch { /* refused below */ }
    const want = manifest && manifest.entryPoints && manifest.entryPoints[rel];
    const have = crypto.createHash('sha256').update(fs.readFileSync(mainFile)).digest('hex');
    if (!want || want !== have) return { ok: false, why: `${rel} does not match the installed version (modified tool or unreadable manifest)` };
    return { ok: true, as: 'P2' };
  }
  const base = path.basename(mainFile);
  if (base === 'agentic-testing.js' || base === 'agentic-testing') {
    let pkg = null;
    try { pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(mainFile), '..', 'package.json'), 'utf8')); } catch { /* refused below */ }
    if (pkg && pkg.name === 'agentic-ai-testing-platform') {
      const cmd = legacyCommand(argv.slice(2));
      if (cmd === '(info)' || READ_ONLY.has(cmd)) return { ok: true, as: 'P3' };
      return { ok: false, why: `platform CLI ${pkg.version || '?'} running "${cmd}" without the Phase 4 protocol` };
    }
  }
  return { ok: false, why: `${mainFile} is not a recognised caller` };
}

/** Throws when an installation in the Phase 4 protocol is resolved by an unclassified caller. */
function assertCaller(toolRoot, opts, fsImpl = fs) {
  if (!toolRoot) return;
  let st = null;
  try { st = fsImpl.lstatSync(path.join(toolRoot, '.upgrade')); } catch { return; } // not in the protocol
  if (!st.isDirectory()) return;
  const verdict = classify({ toolRoot, opts });
  if (verdict.ok) return;
  const err = new Error(`Refused: this installation is managed by the Phase 4 upgrade protocol and ${verdict.why}. Use a platform CLI of version 2.1.0 or later. Nothing was changed.`);
  err.name = 'ConfigError';
  err.code = 'CALLER_REFUSED';
  throw err;
}

module.exports = { assertCaller, classify, legacyCommand, ENTRY_ALLOWLIST, PROTOCOL };
