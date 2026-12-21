// Release source (ARCHITECTURE.md §5.4, D2): GitHub Releases through the GitHub CLI, started as a child
// process with an argument array. The platform never reads, copies, logs or stores a token — `gh` holds the
// sign-in. Preflight, in order: `gh` present → authenticated → the release readable. Each failure stops with
// the documented message and exit 1; no other transport is tried. The offline path is `--from <tgz>`.

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync: realExec } = require('child_process');

const semver = require('./semver');

const REPO = 'ShuraSolutions/agentic-ai-testing-platform';
const ASSETS = ['release.json', 'SHA256SUMS'];
/** The workflow that builds and attests every release (D5). */
const WORKFLOW = '.github/workflows/release.yml';
/**
 * Whether a release with no build attestation is refused even when its digest is registered. GitHub keeps
 * attestations for a private repository only on GitHub Enterprise Cloud; until the repository has them, a
 * release without one is accepted only when its tarball SHA-256 is in the reviewed release-digests.json on the
 * release branch (digests.js, D5 / QA F-02). Set to true once every release is attested (RELEASING.md).
 */
const REQUIRE_ATTESTATION = false;
const NO_ATTESTATION = /HTTP 404|no attestations? (were )?found|no matching attestations/i;

class SourceError extends Error {
  constructor(message, code = 'SOURCE_ERROR') { super(message); this.name = 'SourceError'; this.code = code; }
}

const OFFLINE = 'Or download the three release files (the .tgz, release.json and SHA256SUMS) from the release page in a browser and run the command with --from <the .tgz>.';

function makeSource({ exec = realExec, repo = REPO, env = process.env } = {}) {
  const gh = (args, opts = {}) => exec('gh', args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env, timeout: 300000, ...opts });

  function preflight() {
    try { gh(['--version']); } catch (err) {
      if (err.code === 'ENOENT') throw new SourceError(`GitHub CLI (gh) is not installed. Install it (https://cli.github.com) and run \`gh auth login\`. ${OFFLINE}`, 'GH_MISSING');
      throw new SourceError(`GitHub CLI (gh) could not be started (${err.code || err.status}). ${OFFLINE}`, 'GH_MISSING');
    }
    try { gh(['auth', 'status', '--hostname', 'github.com']); } catch {
      throw new SourceError(`GitHub CLI is not signed in. Run \`gh auth login\`. ${OFFLINE}`, 'GH_UNAUTHENTICATED');
    }
  }

  const noAccess = (what) => new SourceError(`${what} The account has no read access to ${repo}, or the organisation requires SSO authorisation of the gh token (gh auth refresh). ${OFFLINE}`, 'NO_ACCESS');

  /** Published releases, newest first: { version, tag, prerelease, publishedAt }. */
  function list() {
    preflight();
    let out;
    try { out = gh(['release', 'list', '-R', repo, '--limit', '200', '--json', 'tagName,isPrerelease,isDraft,publishedAt']); } catch {
      throw noAccess('Cannot list releases.');
    }
    let rows;
    try { rows = JSON.parse(out); } catch { throw new SourceError('gh printed no JSON for the release list.', 'SOURCE_ERROR'); }
    return rows
      .filter((r) => !r.isDraft && /^v/.test(r.tagName) && semver.valid(r.tagName.slice(1)))
      .map((r) => ({ version: r.tagName.slice(1), tag: r.tagName, prerelease: Boolean(r.isPrerelease), publishedAt: r.publishedAt }))
      .sort((a, b) => semver.compare(b.version, a.version));
  }

  /** Newest release, stable only unless `pre`. */
  function newest({ pre = false } = {}) {
    const r = list().find((x) => pre || !x.prerelease);
    if (!r) throw new SourceError(`No ${pre ? '' : 'stable '}release is published in ${repo}.`, 'NOT_FOUND');
    return r.version;
  }

  /** Downloads the three release files of `version` into `dir` (created). @returns {{tarball: string, origin: 'attested'|'registered'}} */
  function download(version, dir) {
    if (!semver.valid(version)) throw new SourceError(`Not a valid version: ${JSON.stringify(version)}`, 'INVALID_ARGUMENT');
    preflight();
    const tag = `v${version}`;
    try { gh(['release', 'view', tag, '-R', repo, '--json', 'tagName']); } catch (err) {
      if (/release not found/i.test(String(err.stderr || err.message))) throw new SourceError(`Release ${tag} is not published in ${repo} (agentic-testing available lists the releases).`, 'NOT_FOUND');
      throw noAccess(`Release ${tag} cannot be read.`);
    }
    fs.mkdirSync(dir, { recursive: true });
    const file = `agentic-ai-testing-platform-${version}.tgz`;
    try {
      gh(['release', 'download', tag, '-R', repo, '-D', dir, '--clobber', '-p', file, ...ASSETS.flatMap((a) => ['-p', a])]);
    } catch (err) {
      throw new SourceError(`Downloading ${tag} failed (${String(err.stderr || err.message).trim().split('\n')[0]}). ${OFFLINE}`, 'DOWNLOAD_FAILED');
    }
    for (const f of [file, ...ASSETS]) if (!fs.existsSync(path.join(dir, f))) throw new SourceError(`Release ${tag} has no ${f}; it is not a release this manager can install.`, 'DOWNLOAD_FAILED');
    const o = verifyOrigin(path.join(dir, file), version);
    return { tarball: path.join(dir, file), origin: o.origin };
  }

  /**
   * D5 / QA F-02 (option B). The hashes in release.json and SHA256SUMS prove only that the three files belong
   * together; this proves the tarball is the one the project published. Four outcomes:
   *   - a valid attestation from this repository's release workflow for this tag → 'attested';
   *   - no attestation at all → accepted only when release-digests.json on the release branch lists exactly
   *     this tarball's SHA-256 → 'registered'; otherwise refused (NOT_REGISTERED);
   *   - an attestation that does not match → refused (ATTESTATION_FAILED);
   *   - anything else gh reports (network, proxy, unknown error) → refused (ATTESTATION_FAILED).
   * So stripping an attestation, or replacing all three assets consistently, never lets a replaced asset in.
   */
  function verifyOrigin(tarball, version) {
    try {
      gh(['attestation', 'verify', tarball, '-R', repo, '--signer-workflow', `${repo}/${WORKFLOW}`, '--source-ref', `refs/tags/v${version}`, '--format', 'json']);
    } catch (err) {
      const why = String(err.stderr || err.message || '').trim().split(/\r?\n/)[0];
      if (/unknown command|not a gh command|unknown flag/i.test(why)) throw new SourceError(`This GitHub CLI cannot verify release attestations (\`gh attestation verify\` with --signer-workflow and --source-ref; ${why}). Upgrade gh to its latest version. ${OFFLINE}`, 'GH_TOO_OLD');
      if (!REQUIRE_ATTESTATION && NO_ATTESTATION.test(String(err.stderr || err.message || ''))) return registered(tarball, version);
      throw new SourceError(`Release v${version} has no valid build attestation from ${repo}'s release workflow (${why}); it was not installed. Report this to the release maintainers.`, 'ATTESTATION_FAILED');
    }
    return { checked: true, origin: 'attested' };
  }

  /** A release without an attestation: its tarball must be listed in the reviewed digest registry. */
  function registered(tarball, version) {
    const digests = require('./digests');
    const sha = require('crypto').createHash('sha256').update(fs.readFileSync(tarball)).digest('hex');
    let text;
    try {
      const out = JSON.parse(gh(['api', `repos/${repo}/contents/${digests.FILE}?ref=${encodeURIComponent(digests.REF)}`]));
      text = Buffer.from(String(out.content || ''), out.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
    } catch (err) {
      throw new SourceError(`Release v${version} has no build attestation, and ${digests.FILE} on ${digests.REF} could not be read to check it (${String(err.stderr || err.message || '').trim().split(/\r?\n/)[0]}); it was not installed.`, 'REGISTRY_UNREADABLE');
    }
    let r;
    try { r = digests.check(text, version, sha); } catch (err) { throw new SourceError(`${err.message} Release v${version} was not installed. Report this to the release maintainers.`, 'REGISTRY_UNREADABLE'); }
    if (!r.ok) {
      throw new SourceError(r.registered
        ? `Release v${version} is not the tarball that was published: its SHA-256 is ${sha}, the reviewed ${digests.FILE} lists ${r.registered}. It was not installed. Report this to the release maintainers.`
        : `Release v${version} has no build attestation and is not listed in the reviewed ${digests.FILE} on ${digests.REF}; it was not installed. Report this to the release maintainers.`, 'NOT_REGISTERED');
    }
    return { checked: true, origin: 'registered', sha256: sha };
  }

  return { preflight, list, newest, download, verifyOrigin, repo };
}

module.exports = { REPO, WORKFLOW, REQUIRE_ATTESTATION, SourceError, makeSource };
