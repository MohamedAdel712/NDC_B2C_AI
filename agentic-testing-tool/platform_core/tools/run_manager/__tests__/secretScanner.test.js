// PX-1: the knowledge secret scanner (repairGovernance.sanitizeKnowledge) must not read the timestamps this
// platform writes (run folder names, ISO-8601 times) as phone numbers — and must still find every real
// secret, including one standing right next to a timestamp. Fixture values are synthetic, never real.

'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { sanitizeKnowledge } = require('../repairGovernance');
const { formatTimestamp } = require('../runFolderName');

const scan = (s) => sanitizeKnowledge(s);
const clean = (s, label = s) => assert.deepStrictEqual(scan(s).redactions, {}, `expected no finding: ${label}`);
const finds = (s, kind, label = s) => assert.ok((scan(s).redactions[kind] || 0) >= 1, `expected ${kind}: ${label} → ${JSON.stringify(scan(s).redactions)}`);
/** A number-shaped secret is found by the phone or the card-number rule (either refuses the promotion). */
const findsNumber = (s, label = s) => { const r = scan(s).redactions; assert.ok((r.phone || 0) + (r['card-number'] || 0) >= 1, `expected a number finding: ${label} → ${JSON.stringify(r)}`); };

test('not secrets: run-folder timestamps, ISO-8601 dates and times, with and without offsets', () => {
  clean('login-run-001__2026-11-21_13-40-45__Module__Login');
  clean(`customer-run-004__${formatTimestamp(new Date(2027, 1, 28, 23, 59, 59))}__Feature__Checkout`, 'formatTimestamp output');
  clean('runs/login-run-001__2026-11-21_13-40-45__Module__Login/self_healing/attempt-1.diff');
  clean('2026-11-21');
  clean('at 2024-02-29 (leap day)');
  clean('2026-11-21T11:40:51.052Z');
  clean('2026-11-21T11:40:51Z');
  clean('2026-11-21T11:40');
  clean('2026-11-21T11:40:51+04:00');
  clean('2026-11-21T11:40:51.123456-05:30');
});

test('not secrets: the exact entry `state heal promote` writes (table rows and paths of a real heal run)', () => {
  const run = 'login-run-001__2026-11-21_13-40-45__Module__Login';
  const entry = `# REPAIR-001 — Lock banner locator 1\n\n| Field | Value |\n|---|---|\n| Status | Verified — approved by QA Lead |\n| Confirmed by | 1 execution |\n| Source run | \`${run}\` |\n| Repair operation | RO-1 |\n| Test case | TC-LOGIN-001 |\n| Attempt | 1 — replace the stale locator |\n| Patch | \`runs/${run}/self_healing/attempt-1.diff\` (4dbbad5e4c34) |\n| Validated by | \`runs/${run}/execution/ExecutionResults.rerun-1.md\` (Passed) |\n| Confidence (pre-rerun) | 90 (High) |\n| Promoted | 2026-11-21T11:40:51.052Z |\n\n## What happened\n\nReplace #banner1 with getByTestId('lock-banner-1').\n`;
  clean(entry, 'heal promote entry');
  assert.strictEqual(scan(entry).text, entry, 'nothing redacted, text unchanged');
});

test('still secrets: phone numbers in supported formats', () => {
  for (const p of ['+971 50 123 4567', '+1 (555) 010-9999', '050-123-4567', '0501234567', '+44 20 7946 0958', '555.010.9999']) finds(`call ${p} now`, 'phone', p);
});

test('still secrets: tokens, passwords, bearer tokens, keys, private keys, cookies, e-mail, card numbers', () => {
  finds('api_key=FAKE0000fixture0000value', 'credential');
  finds('password: not-a-real-pass-123', 'credential');
  finds('Authorization: Bearer FAKEtoken0000fixture', 'authorization');
  finds('use bearer FAKEtoken0000fixture0000', 'bearer-token');
  finds('eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4', 'jwt');
  finds('AKIA0000FIXTURE00000', 'aws-key');
  finds('-----BEGIN RSA PRIVATE KEY-----\nFIXTURE\n-----END RSA PRIVATE KEY-----', 'private-key');
  finds('Cookie: session=fixture', 'cookie');
  finds('reported by someone@example.com', 'email');
  finds('card 4111 1111 1111 1111', 'card-number');
});

test('a timestamp never shields or extends a real secret next to it', () => {
  finds('2026-11-21 +971 50 123 4567', 'phone', 'phone after a date');
  findsNumber('+971 50 123 4567 2026-11-21', 'phone before a date');
  finds('2026-11-21T11:40:51Z password=FAKEpass0000', 'credential');
  finds('token: 2026-11-21', 'credential', 'a credential whose value looks like a date is still a credential');
  finds('2026-11-21_13-40-45 Bearer FAKEtoken0000fixture', 'bearer-token');
  finds('2026-11-21 someone@example.com', 'email');
  // One document, a timestamp in one place and a phone number elsewhere.
  const doc = '| Source run | `login-run-001__2026-11-21_13-40-45__Module__Login` |\n\nCall the on-call engineer at +971 50 123 4567.\n';
  assert.deepStrictEqual(scan(doc).redactions, { phone: 1 });
  assert.ok(scan(doc).text.includes('2026-11-21_13-40-45'), 'timestamp kept');
  assert.ok(!scan(doc).text.includes('123 4567'), 'phone redacted');
});

test('fail closed: malformed or digit-joined timestamps are treated as numbers', () => {
  findsNumber('2026-13-45', 'month 13');
  findsNumber('2026-02-30', 'no 30 February');
  findsNumber('2025-02-29', 'not a leap year');
  findsNumber('2026-11-21_25-40-45', 'hour 25');
  findsNumber('2026-11-21_13-40-4555512345', 'digits glued to the end');
  findsNumber('5552026-11-21', 'digits glued to the start');
  findsNumber('2026-11-21-555-1234', 'joined by a separator after');
  findsNumber('555 2026-11-21', 'joined by a separator before');
  findsNumber('+2026-11-21', 'leading plus');
});

test('redaction output never contains the secret value', () => {
  const r = scan('pwd=FAKEpass0000value and +971 50 123 4567');
  assert.ok(!r.text.includes('FAKEpass0000value'));
  assert.ok(!r.text.includes('123 4567'));
  assert.match(r.text, /\[REDACTED:credential\]/);
  assert.match(r.text, /\[REDACTED:phone\]/);
});
