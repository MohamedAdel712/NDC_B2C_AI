// TEST-ONLY: writes a small but complete release (tarball + release.json + SHA256SUMS) into a folder, the
// same three files release:build produces, so store and activation tests need no real build.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { tgz } = require('./tarWriter');
const pm = require('../payloadManifest');
const rm = require('../releaseMetadata');

const NAME = 'agentic-ai-testing-platform';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/**
 * @param {string} dir      output folder (created)
 * @param {string} version
 * @param {object} [o]
 * @param {Object<string,string>} [o.files]   extra package files (path → content)
 * @param {object} [o.manifestExtra]          extra PAYLOAD-MANIFEST.json fields (requires, contracts, manager…)
 * @returns {{dir, tarball, release, manifest}}
 */
function makeRelease(dir, version, { files = {}, manifestExtra = {} } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const all = {
    'package.json': `${JSON.stringify({ name: NAME, version })}\n`,
    'bin/agentic-testing.js': `#!/usr/bin/env node\nconsole.log(${JSON.stringify(version)});\n`,
    'platform_core/tools/x.js': `module.exports = ${JSON.stringify(version)};\n`,
    'workflows_and_pipelines/w.md': `w ${version}\n`,
    ...files,
  };
  const manifest = {
    schema: pm.SCHEMA, name: NAME, version,
    requires: { node: '>=22.0.0' },
    compatibility: { upgradeFrom: '>=2.0.0 <3.0.0', migrations: [] },
    contracts: { configVersion: 1, dataSchemas: { 'modules.json': 1 } },
    ...manifestExtra,
    files: Object.entries(all).map(([p, c]) => ({ path: p, sha256: sha(Buffer.from(c)), size: Buffer.byteLength(c) })).sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
  const buf = tgz([
    ...Object.entries(all).map(([p, c]) => ({ name: `package/${p}`, content: c })),
    { name: `package/${pm.FILENAME}`, content: JSON.stringify(manifest) },
  ]);
  const file = `${NAME}-${version}.tgz`;
  const tarball = path.join(dir, file);
  fs.writeFileSync(tarball, buf);
  const release = rm.build({
    version, tag: `v${version}`, channel: /-/.test(version) ? 'prerelease' : 'stable', commit: 'abcdef1',
    publishedAt: '2026-12-01T10:00:00Z', artifact: { file, sha256: sha(buf), size: buf.length },
    requires: manifest.requires, compatibility: { ...manifest.compatibility, breaking: false }, notes: `## [${version}]\n- x\n`,
  });
  const rj = Buffer.from(`${JSON.stringify(release, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'release.json'), rj);
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), rm.formatSha256Sums([{ file, sha256: sha(buf) }, { file: 'release.json', sha256: sha(rj) }]));
  return { dir, tarball, release, manifest };
}

module.exports = { makeRelease, NAME };
