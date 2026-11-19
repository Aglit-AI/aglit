'use strict';

const fs = require('node:fs');

function privateText(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 131072 ||
        (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
      throw Error('Expected a regular owner-only configuration file.');
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { privateText };
