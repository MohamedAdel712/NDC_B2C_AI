#!/usr/bin/env node
// Claude Code PreToolUse hook: no NEW automation source file inside the Automation Root without an approved
// Automation Placement Plan.
//
// Registered for Write | Edit | MultiEdit | NotebookEdit in .claude/settings.json. It reads the tool call from stdin and:
//   - a path outside the Automation Root            -> allowed (not this guard's concern)
//   - an EXISTING file inside the Automation Root   -> allowed: changing existing automation code is governed by
//                                                     Stage 5H's approved-patch workflow (run_manager heal), unchanged
//   - a NEW file inside the Automation Root         -> allowed only when an approved plan in
//                                                     <dataRoot>/runs/<run>/metadata/AutomationPlacementPlan*.json lists
//                                                     it for the current root, identity and standards; otherwise BLOCKED
//   - a configured root that fails its identity gate, for a path inside it -> BLOCKED (fail closed)
//
// Exit 2 with a reason on stderr blocks the tool call (Claude Code hook contract). Shell commands (Bash/PowerShell)
// cannot be judged reliably and are NOT covered — a documented limit, not a guarantee.

'use strict';

const fs = require('fs');
const path = require('path');

const TOOL_ROOT = path.resolve(__dirname, '..', '..', '..');
const GUARDED_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const norm = (p) => path.resolve(p).split(path.sep).join('/').toLowerCase();
const inside = (base, abs) => { const b = norm(base); const a = norm(abs); return a === b || a.startsWith(`${b}/`); };

/**
 * @param {{tool_name?: string, tool_input?: object, cwd?: string}} input  the hook payload
 * @param {{roots?: object}} [opts]
 * @returns {{allow: boolean, reason: string}}
 */
function decide(input, opts = {}) {
  const tool = input && input.tool_name;
  if (!GUARDED_TOOLS.has(tool)) return { allow: true, reason: 'not a file-writing tool' };
  const ti = (input && input.tool_input) || {};
  const raw = ti.file_path || ti.notebook_path;
  if (!raw) return { allow: true, reason: 'no file path' };
  const abs = path.resolve(input.cwd || process.cwd(), raw);

  const { resolveRoots } = require('../platform_paths/paths');
  const pl = require('./placement');
  let roots;
  try { roots = opts.roots || resolveRoots({ startDir: TOOL_ROOT }); } catch (err) {
    return { allow: true, reason: `platform configuration unresolved (${err.code || err.message}); nothing to guard` };
  }
  let gate;
  try { gate = pl.placementRoot({ roots, intent: 'write' }); } catch (err) {
    const configured = roots.automationProjectRoot || (roots.automation && roots.automation.root) || null;
    if (configured && inside(configured, abs)) {
      return { allow: false, reason: `${err.code || 'AUTOMATION_ROOT'}: the Automation Root failed its identity gate, so nothing is written inside it. ${String(err.message).split('\n')[0]}` };
    }
    return { allow: true, reason: 'no usable Automation Root; path is not inside a configured one' };
  }
  if (!inside(gate.root, abs)) return { allow: true, reason: 'outside the Automation Root' };
  if (fs.existsSync(abs)) return { allow: true, reason: 'existing file: governed by the Stage 5H approved-patch workflow' };

  const rel = path.relative(path.resolve(gate.root), abs).split(path.sep).join('/');
  const { refusalFor } = require('./automationWrite');
  const why = refusalFor(gate.root, rel);
  if (why) return { allow: false, reason: `Refused to create ${rel} in the Automation Root: ${why}.` };
  const auth = pl.authorizeNewAutomationFiles({ current: pl.currentBinding(gate, roots.project), relPaths: [rel], plans: pl.approvedPlans({ dataRoot: roots.dataRoot }) });
  if (auth.ok) return { allow: true, reason: `listed in approved plan ${auth.plans[0]}` };
  return {
    allow: false,
    reason: `Blocked: ${rel} is a new file in the Automation Root — ${auth.refused[0].reason}. Run automation_lifecycle/cli.js placement-plan ... --out <dataRoot>/runs/<run>/metadata/AutomationPlacementPlan.json, get it approved (placement-approve --approved-by "<name>"), then write.`,
  };
}

if (require.main === module) {
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { data += c; });
  process.stdin.on('end', () => {
    let input = {};
    try { input = JSON.parse(data || '{}'); } catch { process.exit(0); }
    let verdict;
    try { verdict = decide(input); } catch (err) {
      // An unexpected failure inside the guard must not silently allow a new automation file: fail closed only when
      // the call targets a path we cannot classify — report and block.
      process.stderr.write(`write-guard error: ${err.message}\n`);
      process.exit(2);
    }
    if (!verdict.allow) { process.stderr.write(`${verdict.reason}\n`); process.exit(2); }
    process.exit(0);
  });
}

module.exports = { decide, GUARDED_TOOLS };
