// The genuine 2.0.0 release (abdb99f), exported read-only with `git archive` by the tests that run the
// real old CLI. Those tests need this repository's git history. A copy without it (a .zip download, an
// installed tool folder, a shallow clone) skips them with this reason instead of failing.

'use strict';

const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BASELINE_COMMIT = 'abdb99f';

function hasBaseline() {
  try {
    execFileSync('git', ['-C', REPO, 'cat-file', '-e', `${BASELINE_COMMIT}^{commit}`], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

const BASELINE_SKIP = hasBaseline() ? false : `needs git history with the 2.0.0 baseline commit ${BASELINE_COMMIT} (not a full git checkout)`;

module.exports = { BASELINE_COMMIT, BASELINE_SKIP };
