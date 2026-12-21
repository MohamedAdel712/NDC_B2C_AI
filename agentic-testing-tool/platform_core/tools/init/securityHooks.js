// Security Hook registration — installs, verifies and repairs the platform's Claude Code hooks in a
// target project's .claude/settings.json.
//
// The one hook today is the Automation Write Guard (automation_lifecycle/writeGuardHook.js). Its
// enforcement lives entirely in that script; this file only REGISTERS it, so no policy or approval
// semantics change here.
//
// Rules this file keeps:
//   - settings.json belongs to the project's team. Only the platform's own registration is added,
//     updated or de-duplicated; every other key and hook is left byte-for-byte where it was (key order,
//     indent and line endings are preserved).
//   - Malformed JSON, or a `hooks` block of the wrong shape, is never read as "empty": it is refused.
//   - A registration that looks like ours but cannot be attributed to this installation (another
//     installation's live script, a wrapper command, another event, a narrower matcher) is a CONFLICT:
//     reported, never overwritten.
//   - The hook path is portable: `$CLAUDE_PROJECT_DIR/<tool dir relative to the project>/...`. Never a
//     machine-specific absolute path.
//   - Nothing here executes a hook command found in settings. Only `verifyInstallation` runs a script,
//     and only the platform's own script inside this installation's tool root.
//   - Writes are atomic (temp file + rename), re-verified after writing, and rolled back on failure.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const SETTINGS_REL = '.claude/settings.json';
const GUARD_SCRIPT_REL = 'platform_core/tools/automation_lifecycle/writeGuardHook.js';
const EVENT = 'PreToolUse';
const MATCHER = 'Write|Edit|MultiEdit|NotebookEdit';
const REQUIRED_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const PROJECT_VAR = '$CLAUDE_PROJECT_DIR';

const HOOKS = [{
  id: 'automation-write-guard',
  name: 'Automation Write Guard',
  purpose: 'blocks creating a NEW file inside the Automation Root unless an approved Automation Placement Plan lists it; '
    + 'blocks writes inside a root that fails its identity gate. Existing files stay governed by the Stage 5H '
    + 'approved-patch workflow. Covers Write, Edit, MultiEdit and NotebookEdit (not shell commands).',
}];

const toPosix = (p) => p.split(path.sep).join('/');
const sha256 = (s) => crypto.createHash('sha256').update(s == null ? '' : s).digest('hex');
const samePath = (a, b) => {
  const n = (p) => toPosix(path.resolve(p)).replace(/\/+$/, '');
  return process.platform === 'win32' || /^[a-z]:\//i.test(n(a)) ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

/**
 * The registration this installation needs, expressed relative to the project root.
 * @returns {{ok: boolean, command?: string, scriptPath?: string, toolRel?: string, error?: string}}
 */
function expectedRegistration({ targetRoot, toolRoot }) {
  const rel = path.relative(path.resolve(targetRoot), path.resolve(toolRoot));
  if (path.isAbsolute(rel)) {
    return { ok: false, error: `the tool root ${toPosix(path.resolve(toolRoot))} cannot be expressed relative to the project root (different drive); a portable hook path is impossible` };
  }
  const toolRel = toPosix(rel);
  if (/["$`\\\n\r]/.test(toolRel)) {
    return { ok: false, error: `the tool folder path "${toolRel}" contains characters that are unsafe in a hook command` };
  }
  const scriptRel = toolRel ? `${toolRel}/${GUARD_SCRIPT_REL}` : GUARD_SCRIPT_REL;
  return {
    ok: true,
    toolRel,
    command: `node "${PROJECT_VAR}/${scriptRel}"`,
    scriptPath: toPosix(path.join(path.resolve(toolRoot), GUARD_SCRIPT_REL)),
  };
}

/** Parses settings content. `null` content = no file. Never treats malformed content as empty. */
function parseSettings(content) {
  if (content == null) return { ok: true, missing: true, settings: null };
  let settings;
  try { settings = JSON.parse(content.replace(/^﻿/, '')); } catch (err) {
    return { ok: false, kind: 'invalid-json', error: `${SETTINGS_REL} is not valid JSON (${err.message})` };
  }
  const shape = [];
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) shape.push('the top level is not a JSON object');
  else if (settings.hooks !== undefined) {
    if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) shape.push('"hooks" is not an object');
    else {
      for (const [event, groups] of Object.entries(settings.hooks)) {
        if (!Array.isArray(groups)) { shape.push(`"hooks.${event}" is not an array`); continue; }
        groups.forEach((g, i) => {
          if (!g || typeof g !== 'object' || !Array.isArray(g.hooks)) shape.push(`"hooks.${event}[${i}].hooks" is not an array`);
        });
      }
    }
  }
  if (shape.length) return { ok: false, kind: 'invalid-shape', error: `${SETTINGS_REL} has an unexpected shape: ${shape.join('; ')}` };
  return { ok: true, missing: false, settings };
}

function matcherCovers(matcher) {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (typeof matcher !== 'string') return false;
  let re;
  try { re = new RegExp(`^(?:${matcher})$`); } catch { return false; }
  return REQUIRED_TOOLS.every((t) => re.test(t));
}

/** `node "<path>"` or `node <path>` → the path; anything else (wrappers, extra args) → null. */
function commandScript(command) {
  if (typeof command !== 'string') return null;
  const m = /^\s*node\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*$/.exec(command);
  return m ? (m[1] || m[2] || m[3]) : null;
}

function resolveCommandPath(p, targetRoot) {
  const m = /^(?:\$CLAUDE_PROJECT_DIR|\$\{CLAUDE_PROJECT_DIR\}|%CLAUDE_PROJECT_DIR%)(.*)$/.exec(p);
  if (m) return toPosix(path.join(path.resolve(targetRoot), m[1]));
  return path.isAbsolute(p) ? toPosix(path.resolve(p)) : null; // relative to an unknown cwd: unresolvable
}

/**
 * Every hook registration that references the platform's guard script, classified.
 *   exact    — the expected command on PreToolUse with a matcher covering every guarded tool
 *   outdated — same form, but a different path that is THIS installation's script or a script that no longer
 *              exists (moved/relocated installation): safe to update
 *   conflict — anything else that references the script: reported, never changed
 */
function findRegistrations(settings, { expected, targetRoot, fsImpl = fs }) {
  const out = [];
  const hooks = (settings && settings.hooks) || {};
  for (const [event, groups] of Object.entries(hooks)) {
    groups.forEach((group, gi) => {
      group.hooks.forEach((hook, hi) => {
        const cmd = hook && typeof hook.command === 'string' ? hook.command : '';
        if (!toPosix(cmd).includes(GUARD_SCRIPT_REL)) return;
        const reg = { event, groupIndex: gi, hookIndex: hi, matcher: group.matcher, command: cmd };
        const covers = matcherCovers(group.matcher);
        const script = commandScript(cmd);
        const resolved = script ? resolveCommandPath(script, targetRoot) : null;
        reg.resolvedScript = resolved;
        if (event !== EVENT) { reg.kind = 'conflict'; reg.why = `registered on ${event}, not ${EVENT}`; } else if (hook.type !== 'command') {
          reg.kind = 'conflict'; reg.why = `hook type is "${hook.type}", not "command"`;
        } else if (!covers) {
          reg.kind = 'conflict'; reg.why = `matcher "${group.matcher}" does not cover ${REQUIRED_TOOLS.join(', ')}`;
        } else if (cmd === expected.command) {
          reg.kind = 'exact';
        } else if (!script || !resolved) {
          reg.kind = 'conflict'; reg.why = 'the command is not a plain `node "<script>"` call with a resolvable path';
        } else if (samePath(resolved, expected.scriptPath)) {
          reg.kind = 'outdated'; reg.why = 'points at this installation but not in the portable form';
        } else if (!fsImpl.existsSync(resolved)) {
          reg.kind = 'outdated'; reg.why = `points at ${resolved}, which no longer exists (moved or removed installation)`;
        } else {
          reg.kind = 'conflict'; reg.why = `points at another installation's live script (${resolved})`;
        }
        out.push(reg);
      });
    });
  }
  return out;
}

function detectEol(content) {
  if (!content) return '\n';
  const crlf = (content.match(/\r\n/g) || []).length;
  const lf = (content.match(/(?<!\r)\n/g) || []).length;
  return crlf > lf ? '\r\n' : '\n';
}

function detectIndent(content) {
  const m = /\n(\t|[ ]+)\S/.exec(content || '');
  if (!m) return 2;
  return m[1] === '\t' ? '\t' : m[1].length;
}

function serialize(obj, current) {
  const eol = current ? detectEol(current) : '\n';
  let s = JSON.stringify(obj, null, current ? detectIndent(current) : 2);
  if (eol === '\r\n') s = s.split('\n').join('\r\n');
  if (!current || /\r?\n$/.test(current)) s += eol;
  if (current && current.charCodeAt(0) === 0xFEFF) s = `﻿${s}`;
  return s;
}

/**
 * Decides what to do with a settings file. PURE: content in, proposed content out.
 * @returns {object} plan: {action: 'none'|'create'|'add'|'update'|'dedupe'|'refuse', status, before, after, changes[], problems[], registrations[]}
 */
function planFromContent(content, { targetRoot, toolRoot, fsImpl = fs }) {
  const settingsPath = toPosix(path.join(path.resolve(targetRoot), SETTINGS_REL));
  const base = { settingsPath, before: content, after: content, beforeSha256: sha256(content), changes: [], problems: [], registrations: [], hooks: HOOKS };
  const expected = expectedRegistration({ targetRoot, toolRoot });
  base.expected = expected;
  if (!expected.ok) return { ...base, action: 'refuse', status: 'unportable', problems: [expected.error] };
  base.scriptExists = fsImpl.existsSync(expected.scriptPath);

  const parsed = parseSettings(content);
  if (!parsed.ok) return { ...base, action: 'refuse', status: parsed.kind, problems: [`${parsed.error}. It was not modified.`] };

  const settings = parsed.missing ? {} : parsed.settings;
  const regs = findRegistrations(settings, { expected, targetRoot, fsImpl });
  base.registrations = regs;
  const exact = regs.filter((r) => r.kind === 'exact');
  const outdated = regs.filter((r) => r.kind === 'outdated');
  const conflicts = regs.filter((r) => r.kind === 'conflict');

  if (conflicts.length) {
    return {
      ...base, action: 'refuse', status: 'conflict',
      problems: conflicts.map((r) => `${r.event}[${r.groupIndex}].hooks[${r.hookIndex}] "${r.command}": ${r.why}. Not changed — resolve it by hand, then re-run.`),
    };
  }
  if (exact.length === 1 && !outdated.length) return { ...base, action: 'none', status: 'installed' };

  const next = JSON.parse(JSON.stringify(settings));
  const removals = [];
  let action;
  if (exact.length) {
    action = 'dedupe';
    removals.push(...exact.slice(1), ...outdated);
    for (const r of exact.slice(1)) base.changes.push(`remove duplicate registration ${r.event}[${r.groupIndex}].hooks[${r.hookIndex}] (identical command)`);
    for (const r of outdated) base.changes.push(`remove stale registration ${r.event}[${r.groupIndex}].hooks[${r.hookIndex}] "${r.command}" (${r.why})`);
  } else if (outdated.length) {
    action = 'update';
    const [keep, ...rest] = outdated;
    next.hooks[keep.event][keep.groupIndex].hooks[keep.hookIndex].command = expected.command;
    base.changes.push(`update ${keep.event}[${keep.groupIndex}].hooks[${keep.hookIndex}] command: "${keep.command}" -> "${expected.command}" (${keep.why})`);
    removals.push(...rest);
    for (const r of rest) base.changes.push(`remove stale registration ${r.event}[${r.groupIndex}].hooks[${r.hookIndex}] "${r.command}"`);
  } else {
    action = parsed.missing ? 'create' : 'add';
    if (!next.hooks) next.hooks = {};
    if (!next.hooks[EVENT]) next.hooks[EVENT] = [];
    next.hooks[EVENT].push({ matcher: MATCHER, hooks: [{ type: 'command', command: expected.command }] });
    base.changes.push(`${parsed.missing ? 'create the file with' : 'append'} hooks.${EVENT} entry { matcher: "${MATCHER}", command: ${expected.command} }`);
  }

  // Remove highest indexes first so earlier indexes stay valid; drop a group only when it held nothing else.
  removals.sort((a, b) => (a.event === b.event ? (b.groupIndex - a.groupIndex) || (b.hookIndex - a.hookIndex) : 0));
  for (const r of removals) {
    const group = next.hooks[r.event][r.groupIndex];
    group.hooks.splice(r.hookIndex, 1);
    if (!group.hooks.length) next.hooks[r.event].splice(r.groupIndex, 1);
  }

  return { ...base, action, status: action === 'create' || action === 'add' ? 'missing' : action === 'update' ? 'outdated' : 'duplicate', after: serialize(next, parsed.missing ? null : content) };
}

function readIfExists(abs, fsImpl) {
  try { return fsImpl.readFileSync(abs, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Reads the target project's settings and plans the hook installation. Writes nothing. */
function planHookInstall({ targetRoot, toolRoot, fs: fsImpl = fs }) {
  const abs = path.join(path.resolve(targetRoot), SETTINGS_REL);
  return planFromContent(readIfExists(abs, fsImpl), { targetRoot, toolRoot, fsImpl });
}

/** Minimal line diff (LCS) — settings files are small. */
function lineDiff(before, after) {
  const a = before == null ? [] : before.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const b = after == null ? [] : after.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0; let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push(`  ${a[i]}`); i += 1; j += 1; } else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(`- ${a[i]}`); i += 1; } else { out.push(`+ ${b[j]}`); j += 1; }
  }
  while (i < a.length) { out.push(`- ${a[i]}`); i += 1; }
  while (j < b.length) { out.push(`+ ${b[j]}`); j += 1; }
  return out;
}

/** Human-readable plan: hooks, status, exact diff. */
function renderHookPlan(plan) {
  const lines = ['Security Hooks', '──────────────', `  Settings:  ${plan.settingsPath}${plan.before == null ? ' (does not exist)' : ''}`];
  for (const h of plan.hooks) lines.push(`  Hook:      ${h.name} — ${h.purpose}`);
  if (plan.expected && plan.expected.ok) {
    lines.push(`  Command:   ${plan.expected.command}`);
    lines.push(`  Script:    ${plan.expected.scriptPath}${plan.scriptExists ? '' : ' (not present yet)'}`);
  }
  lines.push(`  Status:    ${plan.status}`);
  if (plan.action === 'none') lines.push('  Change:    none — the registration is installed and correct.');
  for (const p of plan.problems) lines.push(`  PROBLEM:   ${p}`);
  if (plan.changes.length) {
    lines.push('  Proposed changes (nothing else in the file is touched):');
    for (const c of plan.changes) lines.push(`    - ${c}`);
    lines.push('  Exact diff:');
    for (const d of lineDiff(plan.before, plan.after)) lines.push(`    ${d}`);
  }
  return lines.join('\n');
}

function atomicWrite(abs, content, fsImpl) {
  fsImpl.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`;
  fsImpl.writeFileSync(tmp, content, 'utf8');
  try { fsImpl.renameSync(tmp, abs); } catch (err) {
    try { fsImpl.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw err;
  }
}

/**
 * Applies an APPROVED plan: re-checks the file did not change since planning, writes atomically, re-reads and
 * verifies the registration, and restores the original on any failure.
 * @returns {{ok: boolean, message: string}}
 */
function applyHookPlan(plan, { fs: fsImpl = fs, targetRoot, toolRoot } = {}) {
  if (plan.action === 'none') return { ok: true, message: 'Security Hooks already installed and verified — no change.' };
  if (plan.action === 'refuse') return { ok: false, message: `Security Hook installation refused: ${plan.problems.join(' ')}` };
  if (!plan.scriptExists || !fsImpl.existsSync(plan.expected.scriptPath)) {
    return { ok: false, message: `Security Hook installation refused: the guard script ${plan.expected.scriptPath} does not exist (missing or relocated installation). Settings not modified.` };
  }
  const abs = path.join(path.resolve(targetRoot), SETTINGS_REL);
  const now = readIfExists(abs, fsImpl);
  if (sha256(now) !== plan.beforeSha256 || (now == null) !== (plan.before == null)) {
    return { ok: false, message: `Security Hook installation refused: ${SETTINGS_REL} changed after the plan was shown. Re-run to review the new plan. Settings not modified.` };
  }
  const restore = () => {
    if (plan.before == null) { try { fsImpl.rmSync(abs, { force: true }); } catch { /* best effort */ } } else atomicWrite(abs, plan.before, fsImpl);
  };
  try {
    atomicWrite(abs, plan.after, fsImpl);
  } catch (err) {
    try { restore(); } catch { /* original untouched: rename never happened */ }
    return { ok: false, message: `Security Hook installation failed (${err.message}); original settings preserved.` };
  }
  const check = planHookInstall({ targetRoot, toolRoot, fs: fsImpl });
  if (check.action !== 'none' || check.status !== 'installed') {
    restore();
    return { ok: false, message: `Security Hook installation could not be verified (status ${check.status}); original settings restored.` };
  }
  return { ok: true, message: `Security Hooks installed and verified in ${plan.settingsPath}.` };
}

/**
 * Doctor: is the hook installed, valid, executable, unique, and pointing at THIS installation?
 * Runs only the platform's own script (never a command taken from settings), with a benign payload.
 */
function verifyInstallation({ targetRoot, toolRoot, fs: fsImpl = fs, exec = execFileSync }) {
  const plan = planHookInstall({ targetRoot, toolRoot, fs: fsImpl });
  const regs = plan.registrations;
  const exact = regs.filter((r) => r.kind === 'exact');
  const ours = regs.filter((r) => r.kind === 'exact' || (r.resolvedScript && plan.expected.ok && samePath(r.resolvedScript, plan.expected.scriptPath)));
  const report = {
    settingsPath: plan.settingsPath,
    fileStatus: plan.before == null ? 'missing' : ['invalid-json', 'invalid-shape'].includes(plan.status) ? plan.status : 'ok',
    status: plan.status,
    installed: regs.length > 0,
    configValid: plan.status === 'installed',
    registrations: regs.length,
    duplicates: Math.max(0, regs.length - 1),
    pointsToInstallation: exact.length > 0 || ours.length > 0,
    expectedCommand: plan.expected.ok ? plan.expected.command : null,
    scriptPath: plan.expected.ok ? plan.expected.scriptPath : null,
    scriptExists: Boolean(plan.scriptExists),
    executable: false,
    executableDetail: null,
    problems: [...plan.problems, ...regs.filter((r) => r.kind !== 'exact').map((r) => `${r.kind}: "${r.command}" — ${r.why}`)],
    repairable: ['create', 'add', 'update', 'dedupe'].includes(plan.action),
  };
  report.problems = [...new Set(report.problems)];
  if (!report.scriptExists) {
    report.executableDetail = 'guard script not found in this installation';
  } else {
    try {
      exec('node', [plan.expected.scriptPath], { input: JSON.stringify({ tool_name: 'Read', tool_input: {} }), stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000, windowsHide: true });
      report.executable = true;
      report.executableDetail = 'node ran the guard script (benign Read payload, exit 0)';
    } catch (err) {
      report.executableDetail = err.code === 'ENOENT' ? '`node` is not on PATH' : `the guard script failed to run (${String(err.stderr || err.message).split('\n')[0]})`;
    }
  }
  report.ok = report.configValid && report.executable;
  return report;
}

module.exports = {
  HOOKS, SETTINGS_REL, GUARD_SCRIPT_REL, EVENT, MATCHER, REQUIRED_TOOLS,
  expectedRegistration, parseSettings, findRegistrations, planFromContent, planHookInstall,
  renderHookPlan, applyHookPlan, verifyInstallation, lineDiff,
  _internals: { matcherCovers, commandScript, resolveCommandPath, serialize, atomicWrite },
};
