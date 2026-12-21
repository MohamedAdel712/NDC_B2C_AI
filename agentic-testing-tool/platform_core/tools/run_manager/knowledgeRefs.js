'use strict';

// References to External Knowledge (pipeline.md §6 Rule 9 (ii)) that may appear in a pipeline artifact.
//
//   K-nn         an item of a Project Context's Supporting Knowledge section
//   <source>:<path>:<start>-<end>@<commit>   a citation printed by platform_core/tools/knowledge_source
//
// Both are supporting context. Neither is a requirement or the source of an expected value, so the trace
// graph and the assertion contract report one wherever a requirement or an expected source is required.

const KNOWLEDGE_ITEM_RE = /\bK-\d{1,4}\b/g;
const KNOWLEDGE_CITATION_RE = /\b[a-z0-9][a-z0-9-]{1,47}:[^\s|`'"]+:\d+-\d+@[0-9a-f]{7,40}\b/g;

/** Every knowledge reference in a piece of text, in order of first appearance, without duplicates. */
function knowledgeRefsIn(text) {
  const s = String(text ?? '');
  const found = [...s.matchAll(KNOWLEDGE_CITATION_RE), ...s.matchAll(KNOWLEDGE_ITEM_RE)].sort((a, b) => a.index - b.index).map((m) => m[0]);
  return [...new Set(found)];
}

module.exports = { knowledgeRefsIn, KNOWLEDGE_ITEM_RE, KNOWLEDGE_CITATION_RE };
