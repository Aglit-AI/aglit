'use strict';
const fs = require('node:fs'), path = require('node:path');
const { Writable } = require('node:stream');
// One writer per service. Keep the current 8 MiB segment plus two predecessors.
function boundedLog(filename, maxBytes = 8 * 1024 ** 2) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024) throw Error('Invalid log bound');
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  if (fs.realpathSync(path.dirname(filename)) !== path.resolve(path.dirname(filename))) throw Error('Use a real runner log directory');
  for (const file of [filename, filename + '.1', filename + '.2']) {
    if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) throw Error('Unsafe runner log');
    if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw Error('Unsafe runner log link');
    if (fs.existsSync(file) && fs.statSync(file).size > maxBytes) {
      const fd = fs.openSync(file, 'r+');
      try {
        const tail = Buffer.alloc(maxBytes), size = fs.fstatSync(fd).size;
        const count = fs.readSync(fd, tail, 0, tail.length, size - maxBytes);
        fs.ftruncateSync(fd, 0); fs.writeSync(fd, tail, 0, count, 0);
      } finally { fs.closeSync(fd); }
    }
  }
  let bytes = fs.existsSync(filename) ? fs.statSync(filename).size : 0;
  return new Writable({ write(chunk, encoding, done) {
    try {
      if (chunk.length > maxBytes) chunk = chunk.subarray(chunk.length - maxBytes);
      if (bytes + chunk.length > maxBytes) {
        fs.rmSync(filename + '.2', { force: true });
        if (fs.existsSync(filename + '.1')) fs.renameSync(filename + '.1', filename + '.2');
        if (fs.existsSync(filename)) fs.renameSync(filename, filename + '.1');
        bytes = 0;
      }
      fs.appendFileSync(filename, chunk, { mode: 0o600 }); bytes += chunk.length; done();
    } catch (error) { done(error); }
  }});
}
module.exports = { boundedLog };
