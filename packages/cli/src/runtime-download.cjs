'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const need = (value, message) => { if (!value) throw Error(message); };

// Read a single payload from a verified npm tarball. Native tar writes only to
// stdout: package paths, links and lifecycle scripts never write into the guest.
async function packageFile(manifest, file, maximum, signal = AbortSignal.timeout(120000)) {
  const url = new URL(manifest.dist.tarball);
  need(url.protocol === 'https:' && url.hostname === 'registry.npmjs.org' && !url.port && !url.username && !url.password &&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(manifest.dist.integrity), 'Untrusted runtime npm package');
  need(['runtime/desktop-runtime.json', 'runtime/part.bin'].includes(file), 'Unknown runtime payload');
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-runtime-'));
  const archive = path.join(directory, 'package.tgz');
  try {
    const response = await fetch(url, {redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(120000)])});
    need(response.ok && response.body, 'Runtime npm download unavailable');
    const fd = fs.openSync(archive, 'wx', 0o600), digest = crypto.createHash('sha512');
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.length; need(size <= maximum + 2 * 1024 ** 2, 'Runtime npm package exceeds limit');
        digest.update(chunk);
        let offset = 0;
        while (offset < chunk.length) offset += fs.writeSync(fd, chunk, offset, chunk.length - offset);
      }
      need('sha512-' + digest.digest('base64') === manifest.dist.integrity, 'Runtime npm integrity differs');
    } finally { fs.closeSync(fd); }
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/tar.exe') : '/usr/bin/tar';
    const {stdout} = await run(tar, ['-xOf', archive, 'package/' + file], {encoding: 'buffer', maxBuffer: maximum + 1, timeout: 30000, windowsHide: true});
    need(stdout.length > 0 && stdout.length <= maximum, 'Runtime payload exceeds limit');
    return stdout;
  } finally { fs.rmSync(directory, {recursive: true, force: true}); }
}

// The same verified part stream feeds normal downloads and native baseline
// admission, whose existing descriptor custody stays owned by its native worker.
async function* archiveParts({descriptor, parts, signal}) {
  need(parts.length === descriptor.chunks.length && parts.length > 0 && parts.length <= 32, 'Runtime part graph differs');
  const sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
  let received = 0;
  for (const [index, part] of descriptor.chunks.entries()) {
    need(parts[index].name === part.package && parts[index].version === part.version, 'Runtime part identity differs');
    const bytes = await packageFile(parts[index], part.file, part.size, signal);
    need(bytes.length === part.size && crypto.createHash('sha256').update(bytes).digest('hex') === part.sha256 &&
      crypto.createHash('sha512').update(bytes).digest('base64') === part.sha512, 'Runtime part checksum differs');
    received += bytes.length; sha256.update(bytes); sha512.update(bytes);
    yield bytes;
  }
  need(received === descriptor.archive.size && sha256.digest('hex') === descriptor.archive.sha256 &&
    sha512.digest('base64') === descriptor.archive.sha512, 'Runtime archive checksum differs');
}

async function downloadArchive({descriptor, parts, destination, onProgress = () => {}}) {
  const fd = fs.openSync(destination, 'wx', 0o600), owned = fs.fstatSync(fd);
  let received = 0, verified = false;
  try {
    for await (const bytes of archiveParts({descriptor, parts})) {
      let offset = 0;
      while (offset < bytes.length) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
      received += bytes.length; onProgress(received);
    }
    fs.fsyncSync(fd); verified = true;
  } finally {
    fs.closeSync(fd);
    if (!verified) {
      const current = fs.lstatSync(destination);
      if (current.dev === owned.dev && current.ino === owned.ino && current.isFile() && !current.isSymbolicLink()) fs.unlinkSync(destination);
    }
  }
}
module.exports = {packageFile, archiveParts, downloadArchive};
