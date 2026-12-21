// Every entry point declared in package.json must resolve to a real file and load without throwing.
// A removed module that a declared export still points at is a published API that crashes on require.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/** Every string target in `exports` (including nested condition objects). */
function targets(node, trail = []) {
  if (typeof node === 'string') return [{ trail, target: node }];
  return Object.entries(node || {}).flatMap(([k, v]) => targets(v, [...trail, k]));
}

const declared = targets(pkg.exports).concat(pkg.main ? [{ trail: ['main'], target: pkg.main }] : [])
  .concat(Object.entries(pkg.bin || {}).map(([k, v]) => ({ trail: ['bin', k], target: v })));

test('package.json declares exports, and every declared target file exists', () => {
  assert.ok(declared.length > 0);
  for (const { trail, target } of declared) {
    assert.ok(fs.existsSync(path.join(ROOT, target)), `${trail.join(' → ')} points at ${target}, which does not exist`);
  }
});

test('every declared export loads without throwing and exposes an API', () => {
  for (const { trail, target } of targets(pkg.exports).map((t) => ({ ...t }))) {
    let mod;
    assert.doesNotThrow(() => { mod = require(path.join(ROOT, target)); }, `${trail.join(' → ')} (${target}) failed to load`);
    assert.ok(mod && Object.keys(mod).length > 0, `${trail.join(' → ')} (${target}) exports nothing`);
  }
});

test('the ./lifecycle export keeps the surviving Automation Root API', () => {
  const lifecycle = require(path.join(ROOT, pkg.exports['./lifecycle']));
  for (const name of ['resolveAutomationRoot', 'assertModuleDirRetired', 'planAddOnlyWrites', 'writeAddOnly', 'cleanupPackage', 'assertNotBaseline']) {
    assert.equal(typeof lifecycle[name], 'function', `${name} is part of the ./lifecycle API`);
  }
});

// Not checked: exclusions ('!…') and PAYLOAD-MANIFEST.json, which `prepack` generates (scripts/release/payload.js).
const GENERATED = new Set(['PAYLOAD-MANIFEST.json']);

test('files[] entries named in package.json exist', () => {
  for (const f of (pkg.files || []).filter((e) => !e.startsWith('!') && !GENERATED.has(e))) assert.ok(fs.existsSync(path.join(ROOT, f)), `files entry ${f} does not exist`);
});
