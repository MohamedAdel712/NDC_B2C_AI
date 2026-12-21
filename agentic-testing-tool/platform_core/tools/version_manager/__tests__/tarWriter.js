// TEST-ONLY tar WRITER (IMPLEMENTATION-PLAN.md Phase 1, 2a): builds small gzipped ustar archives,
// including deliberately malicious ones, so extraction can be tested against npm. It never reads tar.

'use strict';

const zlib = require('zlib');

const TYPES = { file: '0', link: '1', symlink: '2', dir: '5' };

function octal(n, len) { return `${n.toString(8).padStart(len - 1, '0')}\0`; }

function header({ name, type = 'file', size = 0, linkname = '', mode = type === 'dir' ? 0o755 : 0o644 }) {
  const h = Buffer.alloc(512, 0);
  let prefix = '';
  let base = name;
  if (Buffer.byteLength(name) > 100) {
    const cut = name.lastIndexOf('/', name.length - 2);
    prefix = name.slice(0, cut);
    base = name.slice(cut + 1);
  }
  h.write(base, 0, 100, 'utf8');
  h.write(octal(mode, 8), 100, 'ascii');
  h.write(octal(0, 8), 108, 'ascii');
  h.write(octal(0, 8), 116, 'ascii');
  h.write(octal(size, 12), 124, 'ascii');
  h.write(octal(1767225600, 12), 136, 'ascii');
  h.write('        ', 148, 'ascii');
  h.write(TYPES[type], 156, 'ascii');
  h.write(linkname, 157, 100, 'utf8');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return h;
}

/** entries: [{ name, type?, content?, linkname? }] in archive order. Returns a .tgz Buffer. */
function tgz(entries) {
  const parts = [];
  for (const e of entries) {
    const body = Buffer.from(e.content || '');
    parts.push(header({ ...e, size: (e.type || 'file') === 'file' ? body.length : 0 }));
    if ((e.type || 'file') === 'file' && body.length) {
      parts.push(body, Buffer.alloc((512 - (body.length % 512)) % 512, 0));
    }
  }
  parts.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(parts));
}

module.exports = { tgz };
