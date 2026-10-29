'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

// Extract into a fresh private directory. Defer contained relative symlinks until
// all regular files have been written, so archive links cannot redirect writes.
async function extract(archive, root) {
  const yauzl = require('yauzl');
  const zip = await new Promise((resolve, reject) => yauzl.open(archive, { lazyEntries: true, strictFileNames: true }, (error, value) => error ? reject(error) : resolve(value)));
  const links = [];
  let entries = 0, bytes = 0;
  try {
    await new Promise((resolve, reject) => {
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', entry => {
        void (async () => {
          const name = entry.fileName;
          if (++entries > 200000 || name.length > 4096 || /[\x00-\x1f\\]/.test(name) || path.isAbsolute(name) || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) throw Error('Unsafe archive entry');
          const destination = path.resolve(root, name);
          if (!destination.startsWith(root + path.sep)) throw Error('Archive entry escapes installation');
          bytes += entry.uncompressedSize;
          if (!Number.isSafeInteger(bytes) || bytes > 16 * 1024 ** 3) throw Error('Expanded release exceeds installation limit');
          const mode = entry.externalFileAttributes >>> 16;
          if (name.endsWith('/')) { fs.mkdirSync(destination, { recursive: true, mode: 0o755 }); return; }
          const stream = await new Promise((done, fail) => zip.openReadStream(entry, (error, value) => error ? fail(error) : done(value)));
          if ((mode & 0o170000) === 0o120000) {
            if (entry.uncompressedSize > 4096) throw Error('Archive link too large');
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            const target = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
            const resolved = path.resolve(path.dirname(destination), target);
            if (!target || /[\x00-\x1f\\]/.test(target) || path.isAbsolute(target) || /^[A-Za-z]:/.test(target) || !resolved.startsWith(root + path.sep)) throw Error('Archive link escapes installation');
            links.push({ destination, target });
          } else {
            if ((mode & 0o170000) && (mode & 0o170000) !== 0o100000) throw Error('Unsupported archive entry');
            fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o755 });
            await pipeline(stream, fs.createWriteStream(destination, { flags: 'wx', mode: mode & 0o777 || 0o644 }));
          }
        })().then(() => zip.readEntry(), reject);
      });
      zip.readEntry();
    });
    for (const link of links) fs.mkdirSync(path.dirname(link.destination), { recursive: true, mode: 0o755 });
    for (const link of links) fs.symlinkSync(link.target, link.destination);
    for (const link of links) {
      if (!fs.realpathSync(link.destination).startsWith(root + path.sep)) throw Error('Resolved archive link escapes installation');
    }
  } finally { zip.close(); }
}
module.exports = { extract };
