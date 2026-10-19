'use strict';
// Version 2 retains standard installer ZIPs, never a second unpacked app tree.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const MAX_ARCHIVE_BYTES = 8 * 1024 ** 3;

function hashArchive(filename) {
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_ARCHIVE_BYTES) throw Error('Invalid candidate ZIP');
    const hash = crypto.createHash('sha256'), bytes = Buffer.alloc(1024 * 1024);
    let count, size = 0;
    while ((count = fs.readSync(fd, bytes, 0, bytes.length, null))) {
      size += count;
      if (size > MAX_ARCHIVE_BYTES) throw Error('Candidate ZIP exceeds limit');
      hash.update(bytes.subarray(0, count));
    }
    if (size !== stat.size) throw Error('Candidate ZIP changed while hashing');
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

function readArchiveCandidate(directory, source, platform) {
  if (!path.isAbsolute(directory) || !/^[a-f0-9]{40}$/.test(source) || !['mac', 'win'].includes(platform)) throw Error('Invalid archive candidate identity');
  const receiptPath = path.join(directory, 'receipt.json'), receiptStat = fs.lstatSync(receiptPath);
  if (!receiptStat.isFile() || receiptStat.isSymbolicLink() || receiptStat.size > 1024 * 1024) throw Error('Invalid archive candidate receipt');
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  if (receipt.version !== 2 || receipt.sha !== source || Object.keys(receipt).sort().join(',') !== 'payloads,sha,version' ||
      !receipt.payloads || typeof receipt.payloads !== 'object' || Array.isArray(receipt.payloads) ||
      Object.keys(receipt.payloads).some(key => !['mac', 'win'].includes(key))) throw Error('Archive candidate source mismatch');
  const payload = receipt.payloads[platform];
  if (!payload || Object.keys(payload).sort().join(',') !== 'archive,mode,sha256' || payload.mode !== 'full' ||
      payload.archive !== platform + '/release.zip' || !/^[a-f0-9]{64}$/.test(payload.sha256 || '')) throw Error('Invalid archive candidate payload');
  for (const dir of [directory, path.join(directory, platform)]) {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Candidate path must be a real directory');
  }
  const archive = path.join(directory, payload.archive);
  if (fs.lstatSync(archive).isSymbolicLink() || hashArchive(archive) !== payload.sha256) throw Error('Candidate ZIP checksum mismatch');
  return { archive, sha256: payload.sha256, mode: 'full' };
}

function writeArchiveCandidate(directory, source, archives) {
  if (!path.isAbsolute(directory) || !/^[a-f0-9]{40}$/.test(source) || !archives || typeof archives !== 'object' ||
      Array.isArray(archives) || !Object.keys(archives).length || Object.keys(archives).some(key => !['mac', 'win'].includes(key))) throw Error('Invalid archive candidate');
  if (fs.existsSync(directory)) throw Error('Candidate already exists; never overwrite it');
  const parent = path.dirname(directory);
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, '.archive-candidate-'));
  try {
    const payloads = {};
    for (const [platform, archive] of Object.entries(archives)) {
      if (!path.isAbsolute(archive) || !archive.toLowerCase().endsWith('.zip') || fs.lstatSync(archive).isSymbolicLink()) throw Error('Expected a standard installer ZIP');
      const sha256 = hashArchive(archive);
      fs.mkdirSync(path.join(stage, platform), { mode: 0o700 });
      const target = path.join(stage, platform, 'release.zip');
      if (process.platform === 'darwin') {
        execFileSync('/usr/bin/python3', [path.join(__dirname, 'clone-pipeline-archive.py'), archive, target],
          { timeout: 60000, maxBuffer: 32768, stdio: ['ignore', 'pipe', 'pipe'] });
      } else {
        fs.copyFileSync(archive, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      }
      if (hashArchive(target) !== sha256) throw Error('Copied candidate ZIP checksum mismatch');
      fs.chmodSync(target, 0o444);
      payloads[platform] = { mode: 'full', archive: platform + '/release.zip', sha256 };
    }
    fs.writeFileSync(path.join(stage, 'receipt.json'), JSON.stringify({ version: 2, sha: source, payloads }, null, 2) + '\n', { flag: 'wx', mode: 0o444 });
    // The retention guard also protects interrupted standard release output.
    fs.writeFileSync(path.join(stage, '.aglit-release-output.json'), JSON.stringify({ kind: 'pipeline-standard-archive', source }) + '\n', { flag: 'wx', mode: 0o444 });
    if (fs.existsSync(directory)) throw Error('Candidate appeared during sealing');
    fs.renameSync(stage, directory);
  } finally { if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true }); }
}

module.exports = { hashArchive, readArchiveCandidate, writeArchiveCandidate };
