'use strict';

// Source-type providers: the one place the Knowledge Source Engine learns what a source type can do.
//
// A provider supplies exactly two operations:
//
//   remoteRevision(definition, deps)   the source's current revision identifier, asked of the origin WITHOUT downloading
//                                      content (a Git commit id, a document version, an ETag, a timestamp ...). Two equal
//                                      identifiers mean "nothing changed".
//   fetch({definition, base, dir, execFileSync})
//                                      downloads the approved content into a NEW staging folder and returns
//                                      {staged, commit, commitDate, documents, bytes, skipped}. It never touches the live
//                                      cache; the engine builds the index and promotes the staging folder itself.
//
// `commit` / `commitDate` are the engine's names for "revision identifier" / "its date" and are used for every type.
//
// Only the types registered here are supported. registry.SOURCE_TYPES lists the same names; a type that is not in this table
// is refused with SOURCE_TYPE_UNSUPPORTED and is never guessed or approximated. Adding a type means adding one entry here
// (and its name to registry.SOURCE_TYPES) — nothing in the versioning, pinning, retention or approval-gate code names a type.

const gitSource = require('./gitSource');
const { KnowledgeSourceError } = require('./errors');

const PROVIDERS = Object.freeze({
  'git-markdown': Object.freeze({
    type: 'git-markdown',
    changeDetection: 'git branch head commit id (git ls-remote), compared with the cached commit',
    remoteRevision: (definition, deps) => gitSource.remoteHead(definition, deps),
    fetch: (opts) => gitSource.syncSource(opts),
  }),
});

const supportedTypes = () => Object.keys(PROVIDERS);

function providerFor(type) {
  if (!Object.prototype.hasOwnProperty.call(PROVIDERS, type)) {
    throw new KnowledgeSourceError(`Source type "${type}" has no provider in this version of the Knowledge Engine (supported: ${supportedTypes().join(', ')}). Nothing was synchronized.`, 'SOURCE_TYPE_UNSUPPORTED');
  }
  return PROVIDERS[type];
}

module.exports = { providerFor, supportedTypes };
