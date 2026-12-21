'use strict';

// Asks the Sheen Knowledge server whether it accepts a token: one MCP `initialize` request.
// Returns 'accepted' | 'rejected' | 'unreachable' with the HTTP status; never the token.

async function checkToken(url, token, { timeoutMs = 15000 } = {}) {
  const body = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agentic-testing-token-check', version: '1' } },
  };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    try { await res.body?.cancel(); } catch { /* ignore */ }
    if (res.ok) return { result: 'accepted', status: res.status };
    if (res.status === 401 || res.status === 403) return { result: 'rejected', status: res.status };
    return { result: 'unreachable', status: res.status };
  } catch (err) {
    return { result: 'unreachable', status: null, error: err && err.name === 'TimeoutError' ? 'timed out' : 'network error' };
  }
}

module.exports = { checkToken };
