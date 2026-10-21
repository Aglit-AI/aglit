'use strict';

// Keep reviewed archive custody without allocating another private ZIP on APFS.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { RUNNING_RESERVE_BYTES } = require('./pipeline-disk-budget.cjs');
const MAX_ARCHIVE_BYTES = 8 * 1024 ** 3;

function assertArchiveCapacity(directory, bytes) {
  const disk = fs.statfsSync(directory), free = disk.bavail * disk.bsize;
  if (!Number.isSafeInteger(bytes) || bytes < 0 || !Number.isSafeInteger(free) ||
      free < bytes + RUNNING_RESERVE_BYTES) {
    throw Object.assign(Error('Insufficient disk headroom for release archive staging; 10 GB reserve required'),
      { capacityReason: 'low-space' });
  }
}

function copyReleaseArchiveInput(source, target, expected) {
  if (!path.isAbsolute(source) || !path.isAbsolute(target) ||
      !source.toLowerCase().endsWith('.zip') || path.basename(target) !== 'release.zip' ||
      !/^[a-f0-9]{64}$/.test(expected || '') || fs.lstatSync(source).isSymbolicLink()) {
    throw Error('Absolute reviewed ZIP and separate release.zip output required');
  }
  const input = fs.openSync(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let output;
  try {
    const original = fs.fstatSync(input), parent = fs.lstatSync(path.dirname(target));
    if (!original.isFile() || original.size < 1 || original.size > MAX_ARCHIVE_BYTES ||
        !parent.isDirectory() || parent.isSymbolicLink()) throw Error('Bounded archive and real output directory required');
    const nativeClone = process.platform === 'darwin' && original.dev === parent.dev &&
      original.uid === process.getuid();
    assertArchiveCapacity(path.dirname(target), nativeClone ? 0 : original.size);
    if (nativeClone) {
      // Agle's Node 26 FICLONE reports success but allocates private bytes. Use
      // the existing native forced-clone helper; never retry its failure as a copy.
      execFileSync('/usr/bin/python3', [path.join(__dirname, 'clone-pipeline-archive.py'),
        fs.realpathSync(source), path.join(fs.realpathSync(path.dirname(target)), 'release.zip')],
      { timeout: 60000, maxBuffer: 32768, stdio: ['ignore', 'pipe', 'pipe'] });
      output = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    } else {
      output = fs.openSync(target, 'wx', 0o600);
    }
    const hash = crypto.createHash('sha256'), buffer = Buffer.alloc(1024 * 1024);
    let size = 0, count;
    const read = nativeClone ? output : input;
    while ((count = fs.readSync(read, buffer, 0, buffer.length, null))) {
      if (!nativeClone && size % (32 * 1024 ** 2) === 0) {
        assertArchiveCapacity(path.dirname(target), original.size - size);
      }
      size += count;
      if (size > original.size) throw Error('Release archive changed while staging');
      hash.update(buffer.subarray(0, count));
      if (!nativeClone) {
        let written = 0;
        while (written < count) {
          const countWritten = fs.writeSync(output, buffer, written, count - written);
          if (!countWritten) throw Error('Release archive staging made no write progress');
          written += countWritten;
        }
      }
    }
    if (size !== original.size || hash.digest('hex') !== expected) throw Error('Standard archive SHA-256 mismatch');
    const after = fs.fstatSync(input), current = fs.lstatSync(source), made = fs.fstatSync(output);
    const same = value => ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs', 'mode', 'uid', 'gid', 'nlink']
      .every(key => value[key] === original[key]);
    if (!same(after) || !same(current) || !made.isFile() || made.size !== size ||
        made.nlink !== 1 || made.dev === original.dev && made.ino === original.ino) {
      throw Error('Release archive identity changed while staging');
    }
    fs.fsyncSync(output);
    assertArchiveCapacity(path.dirname(target), 0);
    return { method: nativeClone ? 'native-clone' : 'accounted-copy', logicalBytes: size };
  } finally {
    fs.closeSync(input);
    if (output !== undefined) fs.closeSync(output);
  }
}

function copyReleaseArchive(source, target, expected) {
  if (process.platform === 'darwin' && typeof source === 'string' && path.isAbsolute(source) && fs.existsSync(path.join(path.dirname(path.dirname(source)), 'allocation-owner.json'))) {
    return require('./package-output-use.cjs').withReadSync(source, 'pipeline-controller-archive-input', () => copyReleaseArchiveInput(source, target, expected));
  }
  return copyReleaseArchiveInput(source, target, expected);
}

module.exports = { copyReleaseArchive, assertArchiveCapacity };
