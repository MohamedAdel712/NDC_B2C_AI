// Process identity adapter (Revision 11.1 §3, 11.2.2 §3). classify() returns 'alive' | 'dead' |
// 'unknown'. Only 'dead' permits a takeover. A failed query is never read as death (C1); a hidden
// /proc entry is never read as death (C2: kill(0) decides); a start-time mismatch is death only when
// both values come from the same source (C3). No child process is ever spawned and nothing is killed.

'use strict';

const realFs = require('fs');
const os = require('os');

function readOr(fs, p, fallback = null) { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return fallback; } }

/** Field 22 (starttime, clock ticks since boot) of /proc/<pid>/stat, parsed after the last ')'. */
function procStartTime(fs, pid) {
  const raw = readOr(fs, `/proc/${pid}/stat`);
  if (!raw) return null;
  const rest = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
  return rest[19] || null; // fields 3.. start at index 0, so field 22 is index 19
}

function makeIdentity({ fs = realFs, platform = process.platform, kill = process.kill.bind(process), pid = process.pid, hostname = os.hostname } = {}) {
  const linux = platform === 'linux';
  const bootId = () => (linux ? readOr(fs, '/proc/sys/kernel/random/boot_id') : null);
  const pidNs = () => {
    if (!linux) return null;
    try { return fs.readlinkSync('/proc/self/ns/pid'); } catch { return null; }
  };

  function capture() {
    const start = linux ? procStartTime(fs, pid) : null;
    // uptime: a later uptime smaller than this one proves a reboot happened in between (Windows).
    return { host: hostname(), bootId: bootId(), pidNs: pidNs(), pid, startTime: start, startSource: start ? 'proc-stat-22' : null, uptime: os.uptime() };
  }

  function classify(rec) {
    if (!rec || !Number.isInteger(rec.pid) || rec.pid <= 0) return 'unknown';
    if (rec.host !== hostname()) return 'unknown';
    const boot = bootId();
    if (rec.bootId && boot && rec.bootId !== boot) return 'dead'; // every process ends at reboot
    if (!rec.bootId || !boot) return 'unknown'; // no exact boot evidence: fail closed
    const ns = pidNs();
    if (!ns || rec.pidNs !== ns) return 'unknown';
    try {
      kill(rec.pid, 0);
    } catch (err) {
      if (err.code === 'ESRCH') return 'dead';
      if (err.code !== 'EPERM') return 'unknown';
    }
    if (rec.startTime && rec.startSource === 'proc-stat-22') {
      const now = procStartTime(fs, rec.pid);
      if (now && now !== rec.startTime) return 'dead'; // pid reused: the recorded process has ended
    }
    return 'alive';
  }

  return { capture, classify, bootId };
}

module.exports = { makeIdentity, procStartTime };
