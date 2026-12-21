'use strict';

// Hidden token prompt for `cli.js set` run in a terminal: nothing is echoed while the user types or
// pastes, so the token never appears on screen, in the terminal's scrollback, or in shell history.

// Bracketed-paste markers some terminals wrap around a paste.
const PASTE_MARKERS = /\x1b\[20[01]~/g;

// Applies one chunk of raw keyboard input to the value typed so far. Pure, so it can be tested.
// Returns { value, done, cancelled }: done on Enter, cancelled on Ctrl+C or Ctrl+D.
function applyKeys(value, chunk) {
  let v = value;
  for (const ch of String(chunk).replace(PASTE_MARKERS, '')) {
    if (ch === '\r' || ch === '\n') return { value: v, done: true, cancelled: false };
    if (ch === '\u0003' || ch === '\u0004') return { value: '', done: true, cancelled: true };
    if (ch === '\u007f' || ch === '\b') { v = Array.from(v).slice(0, -1).join(''); continue; }
    if (ch < ' ') continue; // other control keys and escape sequences' lead byte
    v += ch;
  }
  return { value: v, done: false, cancelled: false };
}

// Asks on stderr and reads from the terminal in raw mode without echo.
// Resolves with the typed value; rejects with code CANCELLED on Ctrl+C / Ctrl+D.
function promptHidden(question, { input = process.stdin, output = process.stderr } = {}) {
  return new Promise((resolve, reject) => {
    let value = '';
    output.write(question);
    input.setRawMode(true);
    input.setEncoding('utf8');
    input.resume();

    function finish(err) {
      input.removeListener('data', onData);
      input.setRawMode(false);
      input.pause();
      output.write('\n');
      if (err) reject(err);
      else resolve(value);
    }

    function onData(chunk) {
      const r = applyKeys(value, chunk);
      value = r.value;
      if (r.cancelled) {
        const err = new Error('cancelled');
        err.code = 'CANCELLED';
        finish(err);
      } else if (r.done) finish();
    }

    input.on('data', onData);
  });
}

module.exports = { applyKeys, promptHidden };
