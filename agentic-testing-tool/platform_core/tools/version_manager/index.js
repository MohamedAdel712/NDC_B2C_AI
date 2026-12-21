// Version manager (IMPLEMENTATION-PLAN.md Phases 1 and 5): the version core library shared by the release
// scripts and the installer, plus the version store, live markers and compatibility checks.

'use strict';

module.exports = {
  semver: require('./semver'),
  pathRules: require('./pathRules'),
  payloadManifest: require('./payloadManifest'),
  releaseMetadata: require('./releaseMetadata'),
  extract: require('./extract'),
  store: require('./store'),
  markers: require('./markers'),
  compatibility: require('./compatibility'),
};
