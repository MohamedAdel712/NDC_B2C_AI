'use strict';

const test = require('node:test');
const assert = require('node:assert');
const rm = require('../releaseMetadata');

const H = 'e'.repeat(64);
const good = () => ({
  version: '2.1.0', tag: 'v2.1.0', channel: 'stable', commit: '9f2c1e7d0a4b',
  publishedAt: '2026-12-01T10:12:44Z',
  artifact: { file: 'agentic-ai-testing-platform-2.1.0.tgz', sha256: H, size: 1388210 },
  requires: { node: '>=22.0.0' },
  compatibility: { upgradeFrom: '>=2.0.0 <3.0.0', breaking: false, migrations: [] },
  notes: '## [2.1.0] — 2026-12-01',
});

test('a valid release.json builds unchanged with its schema', () => {
  const r = rm.build(good());
  assert.strictEqual(r.schema, rm.SCHEMA);
  assert.deepStrictEqual(rm.validate(r), []);
  assert.deepStrictEqual(rm.validate({ ...r, version: '2.1.0-rc.1', tag: 'v2.1.0-rc.1', channel: 'prerelease', artifact: { ...r.artifact, file: 'agentic-ai-testing-platform-2.1.0-rc.1.tgz' } }), []);
});

test('validation errors are specific', () => {
  const cases = [
    [{ tag: '2.1.0' }, /tag must be "v2.1.0"/],
    [{ channel: 'nightly' }, /channel must be one of/],
    [{ channel: 'prerelease' }, /does not match version 2\.1\.0 \(not a pre-release\)/],
    [{ commit: 'xyz' }, /commit must be/],
    [{ publishedAt: '2026-12-01 10:00' }, /publishedAt must be/],
    [{ artifact: { file: 'other.tgz', sha256: H, size: 1 } }, /artifact\.file must be "agentic-ai-testing-platform-2\.1\.0\.tgz"/],
    [{ artifact: { file: 'agentic-ai-testing-platform-2.1.0.tgz', sha256: 'ABC', size: 0 } }, /artifact\.sha256.*|artifact\.size/],
    [{ requires: { node: '^18' } }, /requires\.node "\^18" is not a supported range/],
    [{ compatibility: { upgradeFrom: '>=2.0.0', breaking: 'no', migrations: {} } }, /breaking must be true or false/],
    [{ version: '2.1' }, /version "2\.1" is not a valid version/],
    [{ notes: null }, /notes must be a string/],
  ];
  for (const [patch, why] of cases) {
    const p = rm.validate({ schema: rm.SCHEMA, ...good(), ...patch });
    assert.ok(p.some((x) => why.test(x)), `${JSON.stringify(patch)} → ${p.join(' | ')}`);
  }
  assert.throws(() => rm.build({ ...good(), tag: 'x' }), (e) => e.code === 'RELEASE_INVALID' && e.problems.length === 1);
});

test('SHA256SUMS round trip, sorted, in sha256sum format', () => {
  const text = rm.formatSha256Sums([{ file: 'release.json', sha256: 'a'.repeat(64) }, { file: 'agentic-ai-testing-platform-2.1.0.tgz', sha256: H }]);
  assert.strictEqual(text, `${H}  agentic-ai-testing-platform-2.1.0.tgz\n${'a'.repeat(64)}  release.json\n`);
  const m = rm.parseSha256Sums(text);
  assert.strictEqual(m.get('release.json'), 'a'.repeat(64));
  assert.strictEqual(rm.parseSha256Sums(text.replace(/\n/g, '\r\n')).size, 2, 'CRLF accepted');
  assert.strictEqual(rm.parseSha256Sums(`${H} *x.tgz\n`).get('x.tgz'), H, 'binary-mode marker accepted');
});

test('SHA256SUMS: malformed, duplicate or path-bearing lines are refused', () => {
  for (const bad of [`${H} x.tgz\n`, `${H.toUpperCase()}  x.tgz\n`, `${H}  ../x.tgz\n`, `${H}  x.tgz\n${H}  x.tgz\n`, 'garbage\n', `${H}  x.tgz\n\n`]) {
    assert.throws(() => rm.parseSha256Sums(bad), (e) => e.code === 'RELEASE_INVALID', JSON.stringify(bad));
  }
  assert.throws(() => rm.formatSha256Sums([{ file: 'a/b', sha256: H }]), (e) => e.code === 'RELEASE_INVALID');
});
