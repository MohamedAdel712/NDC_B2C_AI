'use strict';

const fs = require('fs');
const { run, recover } = require('./swap');
const { checkPlatform } = require('./platform');
const { TxnError } = require('./errors');

const dirOf = (toolRoot, targetRoot) => (fs.existsSync(toolRoot) ? toolRoot : targetRoot);

function platformReasons(toolRoot, targetRoot) { return checkPlatform(dirOf(toolRoot, targetRoot)).reasons; }

/** True when the transaction may run here. Tests may stand in a platform only under the test runner. */
function platformSupported(toolRoot, targetRoot, opts = {}) {
  if (opts.testPlatform === true && process.env.NODE_TEST_CONTEXT) return true;
  return checkPlatform(dirOf(toolRoot, targetRoot)).ok;
}

module.exports = { run, recover, platformSupported, platformReasons, TxnError };
