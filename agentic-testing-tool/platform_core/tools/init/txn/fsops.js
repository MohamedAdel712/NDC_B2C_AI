// Phase 4 filesystem primitives (Revision 11.2.4, "fsGate"). Every mutation the upgrade transaction
// performs goes through this module, so the allowed operations are few and each one's replace
// semantics is explicit:
//
//   F1 createExcl   open(O_CREAT|O_EXCL) — never replaces
//   F3 link         link(2)              — never replaces (EEXIST)
//   F4 mkdirExcl    mkdir (not recursive)— never replaces (EEXIST)
//   F5 rename       rename(2)            — REPLACES an existing file or empty directory on POSIX.
//                    Callers only rename onto a name inside a folder they just created (private
//                    parent), or onto a live path checked absent (residual Q-DIR / R-PRIV).
//   F2/F6 fsync     file and directory flush. A directory flush is only available on Linux; anywhere
//                    else it throws UNSUPPORTED, which is why the transaction refuses other platforms.
//
// Nothing here deletes anything except `unlinkOwnTemp`, which removes a temporary name this
// process created in a private folder after its bytes are verified under a published name.

'use strict';

const realFs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { TxnError } = require('./errors');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function makeFsOps({ fs = realFs, platform = process.platform, testDirSync = null } = {}) {
  /** lstat without following links. null when the name does not exist. */
  function lstatId(p) {
    let st;
    try { st = fs.lstatSync(p, { bigint: true }); } catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null; throw err; }
    const type = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other';
    return { type, dev: String(st.dev), ino: String(st.ino), nlink: Number(st.nlink), size: Number(st.size) };
  }
  const sameId = (a, b) => Boolean(a && b && a.dev === b.dev && a.ino === b.ino);

  /**
   * Directory-entry flush. Windows (the supported platform): a no-op by contract. The Phase 4 guarantee
   * on Windows is process-kill / application-crash safety only; a killed process cannot lose a rename
   * the kernel already performed, and Node cannot open a directory for flushing on Windows (measured:
   * EPERM). No power-loss claim is made.
   */
  function fsyncDir(dir) {
    if (platform === 'win32') return;
    if (typeof testDirSync === 'function' && process.env.NODE_TEST_CONTEXT) { testDirSync(dir); return; }
    throw new TxnError(`The upgrade transaction is supported on Windows only (this is ${platform}).`, 'UNSUPPORTED');
  }

  /** F1 + F2: creates `p` exclusively, writes, flushes. Returns its identity. */
  function createExcl(p, buf) {
    const fd = fs.openSync(p, 'wx');
    try {
      fs.writeSync(fd, buf, 0, buf.length, 0);
      fs.fsyncSync(fd);
    } catch (err) {
      // The file exists, maybe partly written. It is left in place (never deleted): callers only
      // create in private folders, and recovery treats it as unconfirmed.
      throw new TxnError(`Writing ${p} failed (${err.code || err.message}); durability not confirmed.`, 'IO_UNCERTAIN');
    } finally {
      fs.closeSync(fd);
    }
    return lstatId(p);
  }

  /**
   * Writer-side confirmation (WC1–WC6): temp file in `tmpDir`, flushed, published by link at `dest`
   * (never replacing), destination folder flushed, temp name removed, temp folder flushed.
   */
  function publish(tmpDir, dest, buf) {
    const tmp = path.join(tmpDir, `${path.basename(dest)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    const id = createExcl(tmp, buf);
    try {
      fs.linkSync(tmp, dest);
    } catch (err) {
      if (err.code === 'EEXIST') {
        const there = lstatId(dest);
        if (!sameId(there, id)) { unlinkOwnTemp(tmp, id); throw new TxnError(`${dest} already exists.`, 'EEXIST'); }
      } else {
        throw new TxnError(`Publishing ${dest} failed (${err.code}).`, err.code === 'ENOENT' ? 'ENOENT' : 'IO_UNCERTAIN');
      }
    }
    fsyncDir(path.dirname(dest));
    unlinkOwnTemp(tmp, id);
    fsyncDir(tmpDir);
    return lstatId(dest);
  }

  /** Removes a temp name only while it is still the exact inode this process created. */
  function unlinkOwnTemp(tmp, id) {
    const now = lstatId(tmp);
    // A missing temp name is never read as success (5B): another owner may have neutralized it.
    // The caller decides: ownership lost ⇒ stop; otherwise ⇒ halt.
    if (!now) throw new TxnError(`${tmp} disappeared before cleanup.`, 'TEMP_MISSING');
    if (!sameId(now, id)) throw new TxnError(`${tmp} is not the file this process created; left in place.`, 'BLOCKED');
    fs.unlinkSync(tmp);
  }

  function mkdirExcl(p) { fs.mkdirSync(p); return lstatId(p); }

  /** Writes a file tree copy of `src` into `dest` (dest must not exist). Refuses links. */
  function copyTreeExcl(src, dest) {
    const st = lstatId(src);
    if (!st || st.type !== 'dir') throw new TxnError(`${src} is not a plain directory.`, 'PATH_REFUSED');
    mkdirExcl(dest);
    for (const name of fs.readdirSync(src).sort()) {
      const s = path.join(src, name);
      const d = path.join(dest, name);
      const t = lstatId(s);
      if (t.type === 'dir') copyTreeExcl(s, d);
      else if (t.type === 'file') createExcl(d, fs.readFileSync(s));
      else throw new TxnError(`${s} is a ${t.type}; links and special files are not copied.`, 'PATH_REFUSED');
    }
    fsyncDir(dest);
  }

  /**
   * Full manifest of a tree: relative path → {type, sha256, size, nlink}. Refuses anything that is not
   * a plain file or directory, so a manifest can never be produced through a link.
   */
  function manifest(root) {
    const out = {};
    const walk = (abs, rel) => {
      for (const name of fs.readdirSync(abs).sort()) {
        const a = path.join(abs, name);
        const r = rel ? `${rel}/${name}` : name;
        const t = lstatId(a);
        if (!t) continue;
        if (t.type === 'dir') { out[r] = { type: 'dir' }; walk(a, r); } else if (t.type === 'file') {
          out[r] = { type: 'file', sha256: sha256(fs.readFileSync(a)), size: t.size, nlink: t.nlink };
        } else throw new TxnError(`${a} is a ${t.type}; refused inside a transaction tree.`, 'PATH_REFUSED');
      }
    };
    walk(root, '');
    return out;
  }
  const manifestDigest = (m) => sha256(JSON.stringify(Object.keys(m).sort().map((k) => [k, m[k].type, m[k].sha256 || null])));

  function fileSha(p) { try { return sha256(fs.readFileSync(p)); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } }

  return { fs, platform, sha256, lstatId, sameId, fsyncDir, createExcl, publish, unlinkOwnTemp, mkdirExcl, copyTreeExcl, manifest, manifestDigest, fileSha };
}

module.exports = { makeFsOps, sha256 };
