'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { parse, valid, compare, satisfies, parseRange } = require('../semver');

test('valid and invalid versions', () => {
  for (const v of ['0.0.0', '2.0.0', '10.20.30', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-0.3.7', '1.0.0-x.7.z.92', '1.0.0-x-y-z.--']) assert.ok(valid(v), v);
  for (const v of ['', '1', '1.0', 'v1.0.0', '01.0.0', '1.02.0', '1.0.0-', '1.0.0-01', '1.0.0+build', '1.0.0-a..b', ' 1.0.0', '1.0.0 ', null, 1, '99999999999999999999.0.0']) assert.ok(!valid(v), String(v));
  assert.deepStrictEqual(parse('2.1.0-rc.1').prerelease, ['rc', '1']);
});

test('SemVer §11 ordering, including pre-releases', () => {
  const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '2.0.0-alpha.1', '2.0.0', '10.0.0'];
  for (let i = 0; i < ordered.length; i += 1) {
    for (let j = 0; j < ordered.length; j += 1) {
      assert.strictEqual(compare(ordered[i], ordered[j]), Math.sign(i - j), `${ordered[i]} vs ${ordered[j]}`);
    }
  }
  assert.strictEqual(compare('1.0.0-2', '1.0.0-10'), -1, 'numeric identifiers compare numerically');
  assert.strictEqual(compare('1.0.0-1', '1.0.0-a'), -1, 'numeric before alphanumeric');
  assert.strictEqual(compare('1.0.0-B', '1.0.0-a'), -1, 'alphanumeric identifiers compare in ASCII order');
});

test('ranges: comparators joined by spaces mean AND', () => {
  assert.ok(satisfies('2.1.0', '>=2.0.0 <3.0.0'));
  assert.ok(!satisfies('3.0.0', '>=2.0.0 <3.0.0'));
  assert.ok(!satisfies('1.9.9', '>=2.0.0 <3.0.0'));
  assert.ok(satisfies('2.0.0', '2.0.0'));
  assert.ok(satisfies('2.0.0', '=2.0.0'));
  assert.ok(satisfies('2.0.1', '>2.0.0'));
  assert.ok(satisfies('2.0.0', '<=2.0.0'));
  assert.ok(satisfies('26.0.0', '>=26.0.0'));
  assert.ok(!satisfies('3.0.0-rc.1', '>=3.0.0'), 'a pre-release is below its release');
  assert.ok(!satisfies('3.0.0-rc.1', '>=2.0.0 <3.0.0'), 'an upper bound <3.0.0 excludes the 3.0.0 pre-releases');
  assert.ok(!satisfies('4.0.0-rc.1', '>=2.0.0 <4.0.0'), 'the next MAJOR\'s pre-release is outside canActivate');
  assert.ok(satisfies('2.1.0-rc.1', '>=2.0.0 <4.0.0'), 'a pre-release inside the range stays inside');
  assert.ok(satisfies('3.0.0-rc.1', '<3.0.0-rc.2'), 'a pre-release bound compares by plain order');
  for (const bad of ['', '^1.0.0', '~1.0.0', '1.x', '>=1.0.0 || <0.5.0', '>= 1.0.0', '>=v1.0.0']) {
    assert.throws(() => parseRange(bad), (e) => e.code === 'INVALID_VERSION', bad);
  }
});
