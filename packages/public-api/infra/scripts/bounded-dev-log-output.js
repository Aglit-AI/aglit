'use strict';

const fs = require('node:fs');
const { Writable } = require('node:stream');

// Console writes to a POSIX TTY synchronously. A dev server launched from an Aglit
// terminal must keep serving HTTP even when that terminal's runtime stops reading.
// fs.WriteStream performs the descriptor writes off the request/event loop.
function createBoundedDevLogOutput(fd, { sink, maxBytes = 256 * 1024 } = {}) {
  const output = sink || fs.createWriteStream(null, { fd, autoClose: false });
  let droppedBytes = 0;
  let failed = false;
  output.on('error', () => { failed = true; });
  return new Writable({
    write(chunk, encoding, done) {
      if (failed) {
        done();
        return;
      }
      const notice = droppedBytes
        ? Buffer.from(`[dev logs] Skipped ${droppedBytes} bytes while log output was blocked.\n`)
        : null;
      if (output.writableLength + chunk.length + (notice?.length || 0) > maxBytes) {
        droppedBytes += chunk.length;
      } else {
        if (notice) output.write(notice);
        droppedBytes = 0;
        output.write(chunk);
      }
      done();
    },
  });
}

module.exports = { createBoundedDevLogOutput };
