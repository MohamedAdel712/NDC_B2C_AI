'use strict';

/**
 * One error class for the whole tool. `code` is stable and machine-readable; `message` never carries
 * source content, a credential, or an unredacted repository URL.
 */
class KnowledgeSourceError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'KnowledgeSourceError';
    this.code = code;
  }
}

/** Codes that mean "nothing is wrong with the request, but the answer is unavailable" — CLI exit 2. */
const UNAVAILABLE_CODES = Object.freeze(new Set([
  'SOURCE_UNAVAILABLE', 'CACHE_MISSING', 'CACHE_STALE_DEFINITION', 'CAPABILITY_UNSUPPORTED', 'NO_BASELINE', 'SNAPSHOT_PIN_UNAVAILABLE',
]));

/** Removes credentials from a repository URL before it reaches a message, a log, or a manifest. */
function redactUrl(url) {
  return String(url ?? '').replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1***@');
}

/** Removes anything URL-with-credentials shaped from free text (git stderr, for example). */
function redactText(text) {
  return redactUrl(String(text ?? '')).replace(/\b(password|token|secret|authorization)\b\s*[:=]\s*\S+/gi, '$1=[REDACTED]');
}

module.exports = { KnowledgeSourceError, UNAVAILABLE_CODES, redactUrl, redactText };
