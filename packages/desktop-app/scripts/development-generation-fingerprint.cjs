'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Compare the complete immutable candidate, including assets and permissions.
// No timestamps, manifests, source maps or native files are exempted. A mismatch
// merely forgoes this optimization; readiness and admission remain authoritative.
function fingerprintDevelopmentGeneration(directory) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  function visit(file, relative) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() && !stat.isDirectory())
      throw Error('Development fingerprint requires regular files and directories');
    hash.update(JSON.stringify([relative, stat.isDirectory() ? 'directory' : 'file', stat.mode & 0o777, stat.isFile() ? stat.size : 0]) + '\n');
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort())
        visit(path.join(file, name), relative ? relative + '/' + name : name);
      return;
    }
    const fd = fs.openSync(file, 'r');
    try {
      let count;
      while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0)
        hash.update(buffer.subarray(0, count));
    } finally { fs.closeSync(fd); }
  }
  visit(directory, '');
  return hash.digest('hex');
}

module.exports = { fingerprintDevelopmentGeneration };
