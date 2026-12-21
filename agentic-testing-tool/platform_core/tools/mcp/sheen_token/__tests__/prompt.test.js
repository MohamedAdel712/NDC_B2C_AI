'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { applyKeys, promptHidden } = require('../prompt');

const SAMPLE = 'sheen_pat_abcd1234_EFGH5678ijkl9012';

test('applyKeys: a paste followed by Enter', () => {
  assert.deepEqual(applyKeys('', SAMPLE), { value: SAMPLE, done: false, cancelled: false });
  assert.deepEqual(applyKeys(SAMPLE, '\r'), { value: SAMPLE, done: true, cancelled: false });
  assert.deepEqual(applyKeys('', `${SAMPLE}\r\n`), { value: SAMPLE, done: true, cancelled: false });
});

test('applyKeys: backspace, control keys and bracketed-paste markers', () => {
  assert.equal(applyKeys('abc', '\u007f').value, 'ab');
  assert.equal(applyKeys('abc', '\b\b').value, 'a');
  assert.equal(applyKeys('', '\u007f').value, '');
  assert.equal(applyKeys('', `\x1b[200~${SAMPLE}\x1b[201~`).value, SAMPLE);
  assert.equal(applyKeys('a', '\t\u0001b').value, 'ab');
});

test('applyKeys: Ctrl+C and Ctrl+D cancel and drop what was typed', () => {
  assert.deepEqual(applyKeys(SAMPLE, '\u0003'), { value: '', done: true, cancelled: true });
  assert.deepEqual(applyKeys(SAMPLE, '\u0004'), { value: '', done: true, cancelled: true });
});

function fakeTerminal() {
  const input = new EventEmitter();
  input.rawModes = [];
  input.setRawMode = (on) => input.rawModes.push(on);
  input.setEncoding = () => {};
  input.resume = () => {};
  input.pause = () => {};
  let written = '';
  const output = { write: (s) => { written += s; } };
  return { input, output, written: () => written };
}

test('promptHidden echoes nothing and restores the terminal', async () => {
  const t = fakeTerminal();
  const p = promptHidden('Token: ', t);
  t.input.emit('data', SAMPLE.slice(0, 10));
  t.input.emit('data', `${SAMPLE.slice(10)}\r`);
  assert.equal(await p, SAMPLE);
  assert.equal(t.written(), 'Token: \n', 'only the question and a newline, never the token');
  assert.deepEqual(t.input.rawModes, [true, false], 'raw mode switched off again');
  assert.equal(t.input.listenerCount('data'), 0);
});

test('promptHidden rejects with CANCELLED on Ctrl+C and restores the terminal', async () => {
  const t = fakeTerminal();
  const p = promptHidden('Token: ', t);
  t.input.emit('data', 'abc\u0003');
  await assert.rejects(p, (err) => err.code === 'CANCELLED');
  assert.deepEqual(t.input.rawModes, [true, false]);
});
