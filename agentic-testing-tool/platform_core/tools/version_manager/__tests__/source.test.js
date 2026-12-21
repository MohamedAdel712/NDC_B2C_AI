// Phase 7 — GitHub release source through an injected `gh` (no network). §5.4: gh missing, not signed in, or
// without access each stop with the documented message; nothing else is tried; no token is handled.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { makeSource, REPO } = require('../source');

const crypto = require('crypto');
// The fake download writes 'x' into every asset, so the tarball's SHA-256 is that of 'x'.
const X_SHA = crypto.createHash('sha256').update('x').digest('hex');
const registry = (releases) => JSON.stringify({ content: Buffer.from(JSON.stringify({ format: 1, releases })).toString('base64'), encoding: 'base64' });

function fakeGh({ missing = false, authed = true, access = true, releases = [], assets = null, attestation = 'ok', digests = registry({}) } = {}) {
  const calls = [];
  const exec = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    assert.strictEqual(cmd, 'gh');
    assert.ok(Array.isArray(args), 'argument array, no shell');
    if (missing) { const e = new Error('spawn gh ENOENT'); e.code = 'ENOENT'; throw e; }
    if (args[0] === '--version') return 'gh version 2.0.0\n';
    if (args[0] === 'auth') { if (!authed) { const e = new Error('not logged in'); e.status = 1; throw e; } return ''; }
    if (!access) { const e = new Error('HTTP 404'); e.status = 1; throw e; }
    if (args[0] === 'release' && args[1] === 'list') return JSON.stringify(releases);
    if (args[0] === 'release' && args[1] === 'view') {
      if (attestation === 'unpublished') { const e = new Error('gh failed'); e.stderr = 'release not found\n'; throw e; }
      return '{"tagName":"x"}';
    }
    if (args[0] === 'release' && args[1] === 'download') {
      const dir = args[args.indexOf('-D') + 1];
      for (const f of assets || args.filter((a, i) => args[i - 1] === '-p')) fs.writeFileSync(path.join(dir, f), 'x');
      return '';
    }
    if (args[0] === 'api' && /contents\/release-digests\.json\?ref=main$/.test(args[1])) {
      if (digests === null) { const e = new Error('gh failed'); e.stderr = 'HTTP 502: Bad Gateway\n'; throw e; }
      return digests;
    }
    if (args[0] === 'attestation' && args[1] === 'verify') {
      if (attestation === 'ok') return '[]';
      const e = new Error('gh failed');
      e.stderr = {
        old: 'unknown command "attestation" for "gh"\n',
        none: 'Error: no attestations found for subject\n',
        http404: 'Error: failed to fetch attestations: HTTP 404: Not Found (https://api.github.com/repos/x/y/attestations/sha256:abc)\n',
        mismatch: 'Error: verification failed: expected SourceRepositoryRef to be refs/tags/v2.1.0\n',
        proxy404: 'Error: HTTP 404 from corporate proxy\n',
        signature: 'Error: verifying with issuer: invalid signature\n',
        network: 'Error: dial tcp: lookup api.github.com: no such host\n',
        flag: 'unknown flag: --source-ref\n',
      }[attestation];
      throw e;
    }
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  return { exec, calls };
}

const REL = [
  { tagName: 'v2.1.0', isPrerelease: false, isDraft: false, publishedAt: '2026-12-01T00:00:00Z' },
  { tagName: 'v2.2.0-rc.1', isPrerelease: true, isDraft: false, publishedAt: '2026-12-05T00:00:00Z' },
  { tagName: 'v2.0.1', isPrerelease: false, isDraft: false, publishedAt: '2026-11-01T00:00:00Z' },
  { tagName: 'v9.0.0', isPrerelease: false, isDraft: true, publishedAt: null },
  { tagName: 'nightly', isPrerelease: true, isDraft: false, publishedAt: null },
];

test('list: newest first, drafts and non-version tags dropped; newest() is stable unless --pre', () => {
  const g = fakeGh({ releases: REL });
  const s = makeSource({ exec: g.exec });
  assert.deepStrictEqual(s.list().map((r) => [r.version, r.prerelease]), [['2.2.0-rc.1', true], ['2.1.0', false], ['2.0.1', false]]);
  assert.strictEqual(s.newest(), '2.1.0');
  assert.strictEqual(s.newest({ pre: true }), '2.2.0-rc.1');
  assert.ok(g.calls.some((c) => c.args.includes('-R') && c.args.includes(REPO)));
});

test('preflight: gh missing, not signed in, no access — each its own message and code; nothing else tried', () => {
  const cases = [
    [{ missing: true }, 'GH_MISSING', /GitHub CLI \(gh\) is not installed.*gh auth login.*--from <the \.tgz>/],
    [{ authed: false }, 'GH_UNAUTHENTICATED', /not signed in\. Run `gh auth login`.*--from/],
    [{ access: false }, 'NO_ACCESS', /no read access to ShuraSolutions\/agentic-ai-testing-platform.*SSO.*--from/],
  ];
  for (const [o, code, why] of cases) {
    const g = fakeGh({ ...o, releases: REL });
    assert.throws(() => makeSource({ exec: g.exec }).list(), (e) => e.code === code && why.test(e.message), code);
    assert.ok(g.calls.every((c) => c.cmd === 'gh'), 'no other transport');
  }
});

test('download: the build attestation must come from the release workflow for this tag; missing or old gh refuses', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-src-'));
  try {
    const g = fakeGh();
    makeSource({ exec: g.exec }).download('2.1.0', path.join(dir, 'a'));
    const v = g.calls.find((c) => c.args[0] === 'attestation');
    assert.deepStrictEqual(v.args.slice(3), ['-R', REPO, '--signer-workflow', `${REPO}/.github/workflows/release.yml`, '--source-ref', 'refs/tags/v2.1.0', '--format', 'json']);
    assert.strictEqual(path.basename(v.args[2]), 'agentic-ai-testing-platform-2.1.0.tgz');
    assert.strictEqual(makeSource({ exec: fakeGh().exec }).download('2.1.0', path.join(dir, 'a2')).origin, 'attested');
    // An attestation that exists but does not match (another workflow, another tag, another digest) refuses.
    assert.throws(() => makeSource({ exec: fakeGh({ attestation: 'mismatch' }).exec }).download('2.1.0', path.join(dir, 'b')), (e) => e.code === 'ATTESTATION_FAILED' && /no valid build attestation[\s\S]*verification failed/.test(e.message));
    assert.throws(() => makeSource({ exec: fakeGh({ attestation: 'old' }).exec }).download('2.2.0', path.join(dir, 'c')), (e) => e.code === 'GH_TOO_OLD');
    // QA F-02, option B: no attestation (gh's "no attestations found" or an HTTP 404, whoever sent it) is
    // accepted only when the reviewed release-digests.json on main lists exactly this tarball;
    // pre-releases and older versions are checked the same way. Every other outcome is refused.
    const { REQUIRE_ATTESTATION } = require('../source');
    let n = 0;
    for (const v of ['2.1.0', '2.1.0-rc.1', '2.0.1']) {
      for (const none of ['none', 'http404', 'proxy404']) {
        const at = (digests) => { const g2 = fakeGh({ attestation: none, digests }); n += 1; return [g2, () => makeSource({ exec: g2.exec }).download(v, path.join(dir, `d${n}`))]; };
        const [g2, listed] = at(registry({ [v]: X_SHA }));
        if (REQUIRE_ATTESTATION) assert.throws(listed, (e) => e.code === 'ATTESTATION_FAILED');
        else assert.strictEqual(listed().origin, 'registered', `${v} ${none}`);
        assert.ok(g2.calls.some((c) => c.args[0] === 'attestation'), v);
        if (REQUIRE_ATTESTATION) continue;
        assert.throws(at(registry({}))[1], (e) => e.code === 'NOT_REGISTERED' && /not listed in the reviewed release-digests\.json/.test(e.message), `${v} ${none}: not listed`);
        assert.throws(at(registry({ [v]: 'a'.repeat(64) }))[1], (e) => e.code === 'NOT_REGISTERED' && /not the tarball that was published/.test(e.message), `${v} ${none}: another digest`);
        assert.throws(at(null)[1], (e) => e.code === 'REGISTRY_UNREADABLE', `${v} ${none}: registry unreadable`);
        assert.throws(at(JSON.stringify({ content: Buffer.from('{"format":2}').toString('base64'), encoding: 'base64' }))[1], (e) => e.code === 'REGISTRY_UNREADABLE', `${v} ${none}: registry malformed`);
      }
    }
    for (const bad of ['signature', 'network']) {
      assert.throws(() => makeSource({ exec: fakeGh({ attestation: bad, digests: registry({ '2.1.0': X_SHA }) }).exec }).download('2.1.0', path.join(dir, `e-${bad}`)), (e) => e.code === 'ATTESTATION_FAILED', `${bad} is refused even when the digest is registered`);
    }
    assert.throws(() => makeSource({ exec: fakeGh({ attestation: 'flag' }).exec }).download('2.1.0', path.join(dir, 'e-flag')), (e) => e.code === 'GH_TOO_OLD');
    assert.throws(() => makeSource({ exec: fakeGh({ attestation: 'unpublished' }).exec }).download('9.9.9', path.join(dir, 'u')), (e) => e.code === 'NOT_FOUND' && /not published/.test(e.message), 'an unpublished version is not reported as an access problem');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('download: the three release files into the folder; a release without them is refused; no token in any argument', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atp-src-'));
  try {
    const g = fakeGh();
    const { tarball: tgz } = makeSource({ exec: g.exec, env: { ...process.env, GH_TOKEN: 'ghp_secretvalue' } }).download('2.1.0', path.join(dir, 'a'));
    assert.strictEqual(path.basename(tgz), 'agentic-ai-testing-platform-2.1.0.tgz');
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'a')).sort(), ['SHA256SUMS', 'agentic-ai-testing-platform-2.1.0.tgz', 'release.json']);
    assert.ok(!g.calls.some((c) => c.args.join(' ').includes('ghp_')), 'the token never appears in arguments');
    const partial = fakeGh({ assets: ['agentic-ai-testing-platform-2.1.0.tgz'] });
    assert.throws(() => makeSource({ exec: partial.exec }).download('2.1.0', path.join(dir, 'b')), (e) => e.code === 'DOWNLOAD_FAILED' && /has no release\.json/.test(e.message));
    assert.throws(() => makeSource({ exec: fakeGh().exec }).download('latest', path.join(dir, 'c')), (e) => e.code === 'INVALID_ARGUMENT');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
