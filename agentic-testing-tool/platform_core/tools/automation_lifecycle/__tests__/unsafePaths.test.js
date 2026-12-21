// The add-only gate (and Self-Healing repair paths) refuse unsafe Windows path forms on EVERY platform:
// alternate data streams, colons, reserved device names, trailing dots/spaces, 8.3 short-name aliases,
// invalid characters, empty and "." segments. Disposable temp roots only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { planAddOnlyWrites, writeAddOnly, unsafePathReason } = require('../automationWrite');
const { resolveRepairPath } = require('../../run_manager/repairPatch');

function root() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unsafe-'));
  fs.writeFileSync(path.join(dir, 'pom.xml'), '<project/>\n');
  return dir;
}

const UNSAFE = [
  'pom.xml:evil', 'pom.xml::$DATA', 'src/A:B/x.java', 'C:x.java',
  'PRN.java', 'src/nul', 'CON', 'aux.txt', 'COM1.txt', 'lpt9.java', 'com¹.java',
  'pom.xml.', 'src/Page.java ', 'POM~1.XML',
  'x?.java', 'a<b.java', 'a|b.java', 'a"b.java', 'a*b.java', 'tab\there.java',
  'a//b.java', 'a/./b.java', './a.java',
];

test('unsafePathReason refuses every unsafe Windows form, independent of the host platform', () => {
  for (const p of UNSAFE) assert.ok(unsafePathReason(p), `${JSON.stringify(p)} must be refused`);
  for (const ok of ['src/test/java/Zz/NewProbe.java', 'src/main/java/AdminPages/Console_Page.java', 'data/null-values.json', 'docs/a.b.c.md', 'Contract.java', 'Printer.java']) {
    assert.equal(unsafePathReason(ok), null, `${ok} is a normal file name`);
  }
});

test('the add-only gate refuses unsafe forms; an alternate data stream never touches the existing file', () => {
  const dir = root();
  try {
    const verdict = planAddOnlyWrites(dir, [...UNSAFE, 'src/New.java']);
    assert.deepEqual(verdict.allowed, ['src/New.java']);
    assert.equal(verdict.refused.length, UNSAFE.length);
    const before = fs.readFileSync(path.join(dir, 'pom.xml'));
    const beforeStat = fs.statSync(path.join(dir, 'pom.xml'));
    assert.throws(() => writeAddOnly(dir, 'pom.xml:evil', 'hidden'), (e) => e.code === 'WRITE_REFUSED' && /alternate data stream/.test(e.message));
    assert.throws(() => writeAddOnly(dir, 'PRN.java', 'x'), (e) => e.code === 'WRITE_REFUSED');
    assert.deepEqual(fs.readFileSync(path.join(dir, 'pom.xml')), before, 'the existing file is untouched');
    assert.equal(fs.statSync(path.join(dir, 'pom.xml')).mtimeMs, beforeStat.mtimeMs);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['pom.xml'], 'nothing was created');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Self-Healing repair paths apply the same checks (and still resolve a normal file)', () => {
  const dir = root();
  try {
    for (const p of ['pom.xml:evil', 'PRN.java', 'POM~1.XML', 'pom.xml.']) {
      assert.throws(() => resolveRepairPath(os.tmpdir(), `automation_root/${p}`, { automationRoot: dir }), (e) => e.code === 'REPAIR_PATH_REFUSED', p);
    }
    assert.equal(resolveRepairPath(os.tmpdir(), 'automation_root/pom.xml', { automationRoot: dir }), path.join(dir, 'pom.xml'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
