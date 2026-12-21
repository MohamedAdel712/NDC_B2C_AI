// TEST-ONLY: real release artifacts (tarball + release.json + SHA256SUMS) of this working tree at a chosen
// version, made exactly as release:build packs (payload manifest from scripts/release/payload.js).

'use strict';

const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const lib = require('../../../../scripts/release/lib');
const { generate } = require('../../../../scripts/release/payload');
const rm = require('../releaseMetadata');
const { findNpmCli } = require('../extract');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const NPM = findNpmCli();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** Returns release(version, { upgradeFrom }) → tarball path, building into `work`. */
function releaseMaker(work) {
  const FILES = NPM ? lib.packList(REPO).filter((f) => f !== lib.FILENAME) : [];
  
  /** Release artifacts of this working tree as `version`: the three files release:build makes. */
  function release(version, { upgradeFrom } = {}) {
    const stage = path.join(work, `stage-${version}`);
    for (const rel of FILES) {
      const d = path.join(stage, ...rel.split('/'));
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(path.join(REPO, ...rel.split('/')), d);
    }
    const pj = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
    fs.writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify({ ...pj, version }, null, 2)}\n`);
    const m = generate(stage);
    if (upgradeFrom) {
      m.compatibility.upgradeFrom = upgradeFrom;
      fs.writeFileSync(path.join(stage, lib.FILENAME), `${JSON.stringify(m, null, 2)}\n`);
    }
    const out = path.join(work, `dl-${version}`);
    fs.mkdirSync(out);
    const r = lib.npm(['pack', '--ignore-scripts', '--json', `--pack-destination=${out}`], { cwd: stage });
    assert.strictEqual(r.status, 0, r.stderr);
    const file = JSON.parse(r.stdout)[0].filename;
    const buf = fs.readFileSync(path.join(out, file));
    const rel = rm.build({
      version, tag: `v${version}`, channel: /-/.test(version) ? 'prerelease' : 'stable', commit: 'abcdef1',
      publishedAt: '2026-12-01T10:00:00Z', artifact: { file, sha256: sha(buf), size: buf.length },
      requires: m.requires, compatibility: { upgradeFrom: m.compatibility.upgradeFrom, breaking: false, migrations: [] }, notes: `## [${version}]\n- x\n`,
    });
    const rj = Buffer.from(`${JSON.stringify(rel, null, 2)}\n`);
    fs.writeFileSync(path.join(out, 'release.json'), rj);
    fs.writeFileSync(path.join(out, 'SHA256SUMS'), rm.formatSha256Sums([{ file, sha256: sha(buf) }, { file: 'release.json', sha256: sha(rj) }]));
    return path.join(out, file);
  }
  
  return release;
}

module.exports = { releaseMaker, NPM };
