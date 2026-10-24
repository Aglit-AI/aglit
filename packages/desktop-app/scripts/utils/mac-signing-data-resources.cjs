'use strict';
const fs = require('node:fs');
const path = require('node:path');

// osx-sign's binary-file discovery includes fonts, images and locale data.
// The enclosing app's resource seal covers these; only native code needs its
// own signature. Check the header too, so a renamed executable is still signed.
const dataExtensions = new Set(['.pak', '.png', '.woff', '.woff2', '.ttf', '.wasm', '.icns', '.ico']);
const nativeMagic = new Set(['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca']);

function isDataResource(file) {
  if (!dataExtensions.has(path.extname(file).toLowerCase())) return false;
  if (!fs.lstatSync(file).isFile()) return false;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(4);
    const length = fs.readSync(fd, header, 0, header.length, 0);
    return length < 4 || !nativeMagic.has(header.toString('hex'));
  } finally {
    fs.closeSync(fd);
  }
}

function withDataResourceIgnore(options) {
  if (options.platform !== 'darwin' || options.type !== 'distribution') return options;
  const prior = options.ignore === undefined || options.ignore === null ? []
    : Array.isArray(options.ignore) ? options.ignore : [options.ignore];
  return {
    ...options,
    ignore: file => isDataResource(file) || prior.some(pattern =>
      typeof pattern === 'function' ? pattern(file) : Boolean(file.match(pattern))),
  };
}

module.exports = { isDataResource, withDataResourceIgnore };
