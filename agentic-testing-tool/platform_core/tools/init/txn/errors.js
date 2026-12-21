'use strict';

/**
 * Codes: UNSUPPORTED (platform gate) · PATH_REFUSED (path policy) · EEXIST / ENOENT (primitive
 * outcome) · IO_UNCERTAIN (durability not confirmed — halts) · BLOCKED (state cannot be proven;
 * nothing is changed) · HALTED (a HALT slot is triggered) · OWNERSHIP_LOST (a newer owner exists) ·
 * OWNER_ACTIVE (previous owner alive or unknown) · LEGACY_REFUSED · RECONCILE (data preserved, a human
 * must reconcile) · CRASH (test-only injected process death).
 */
class TxnError extends Error {
  constructor(message, code) { super(message); this.name = 'TxnError'; this.code = code; }
}

module.exports = { TxnError };
