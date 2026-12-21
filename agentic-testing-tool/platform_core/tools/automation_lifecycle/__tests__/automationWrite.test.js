const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { planAddOnlyWrites, writeAddOnly, AutomationWriteError } = require('../automationWrite');

function root() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'addonly-'));
  const auto = path.join(base, 'Core-Automation-Code');
  fs.mkdirSync(path.join(auto, 'src', 'test'), { recursive: true });
  fs.writeFileSync(path.join(auto, 'pom.xml'), '<project/>');
  return { base, auto };
}
const cleanup = (r) => fs.rmSync(r.base, { recursive: true, force: true });
const reasonOf = (v, p) => (v.refused.find((x) => x.path === p) || {}).reason || '';

test('new files inside the Automation Root are allowed; existing files, escapes and duplicates are refused', () => {
  const r = root();
  try {
    const v = planAddOnlyWrites(r.auto, ['src/test/NewTest.java', 'pom.xml', '../Core-Agentic/x.java', 'a/../../x', 'C:/x.java', '/etc/x', 'src/test/NewTest.java']);
    assert.deepEqual(v.allowed, ['src/test/NewTest.java']);
    assert.match(reasonOf(v, 'pom.xml'), /already exists/);
    assert.match(reasonOf(v, '../Core-Agentic/x.java'), /\.\./);
    assert.match(reasonOf(v, 'C:/x.java'), /absolute/);
    assert.match(reasonOf(v, '/etc/x'), /absolute/);
    assert.match(reasonOf(v, 'src/test/NewTest.java'), /twice/);
    assert.equal(v.ok, false);
  } finally { cleanup(r); }
});

/** An approved Automation Placement Plan for one page file (writeAddOnly has no plan-less mode). */
function approvedFor(auto) {
  // eslint-disable-next-line global-require
  const { buildPlacementPlan, approvePlacementPlan } = require('../placement');
  // eslint-disable-next-line global-require
  const { readProjectConfig } = require('../../platform_paths/projectConfig');
  const project = readProjectConfig({ automation: { framework: { id: 'selenium', language: 'java' }, placement: { page: 'src/test/java/pages/{Name}Page.java', locator: null, test: null, testData: null } } }, {});
  const plan = approvePlacementPlan(buildPlacementPlan({ root: auto, rootId: null, project, module: 'shop', name: 'New', assets: ['page:New'] }), 'Dana Reviewer');
  return { plan, current: { root: auto, rootId: null, standardsSha256: null } };
}

test('writeAddOnly refuses without an approved Placement Plan, even for a valid new path', () => {
  const r = root();
  try {
    assert.throws(() => writeAddOnly(r.auto, 'src/test/java/pages/NewPage.java', 'x'), (e) => e.code === 'PLACEMENT_PLAN_REQUIRED');
    const { plan, current } = approvedFor(r.auto);
    const unapproved = { ...plan, approval: null };
    assert.throws(() => writeAddOnly(r.auto, 'src/test/java/pages/NewPage.java', 'x', { plan: unapproved, current }), (e) => e.code === 'PLACEMENT_NOT_APPROVED');
    assert.throws(() => writeAddOnly(r.auto, 'src/test/java/pages/OtherPage.java', 'x', { plan, current }), (e) => e.code === 'PLACEMENT_NOT_APPROVED');
    assert.equal(fs.existsSync(path.join(r.auto, 'src/test/java/pages')), false);
  } finally { cleanup(r); }
});

test('writeAddOnly creates a file and folders, and never overwrites — even when called twice', () => {
  const r = root();
  try {
    const auth = approvedFor(r.auto);
    const abs = writeAddOnly(r.auto, 'src/test/java/pages/NewPage.java', 'class NewPage {}', auth);
    assert.equal(fs.readFileSync(abs, 'utf8'), 'class NewPage {}');
    assert.throws(() => writeAddOnly(r.auto, 'src/test/java/pages/NewPage.java', 'changed', auth), (e) => e instanceof AutomationWriteError && e.code === 'WRITE_REFUSED');
    assert.equal(fs.readFileSync(abs, 'utf8'), 'class NewPage {}');
    assert.throws(() => writeAddOnly(r.auto, 'pom.xml', 'x', auth), (e) => e.code === 'WRITE_REFUSED');
    assert.equal(fs.readFileSync(path.join(r.auto, 'pom.xml'), 'utf8'), '<project/>');
  } finally { cleanup(r); }
});

test('nothing is ever written outside the Automation Root', () => {
  const r = root();
  try {
    assert.throws(() => writeAddOnly(r.auto, '../escaped.txt', 'x'), (e) => e.code === 'WRITE_REFUSED');
    assert.equal(fs.existsSync(path.join(r.base, 'escaped.txt')), false);
  } finally { cleanup(r); }
});

test('a symlink or junction leaving the root is refused', (t) => {
  const r = root();
  try {
    const outside = path.join(r.base, 'outside');
    fs.mkdirSync(outside);
    try { fs.symlinkSync(outside, path.join(r.auto, 'link'), 'junction'); } catch { t.skip('cannot create a link here'); return; }
    const v = planAddOnlyWrites(r.auto, ['link/evil.java']);
    assert.equal(v.ok, false);
    assert.match(v.refused[0].reason, /symbolic link or junction/);
    assert.equal(fs.readdirSync(outside).length, 0);
  } finally { cleanup(r); }
});
