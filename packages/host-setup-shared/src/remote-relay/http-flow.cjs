const { CHUNK_BYTES, Kind, frame } = require('./http-frames.cjs');

function relaySender(send) {
  let waiting;
  let failure;
  return {
    async write(bytes) {
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
        if (failure) throw failure;
        if (waiting) throw new Error('Relay sender already awaiting acknowledgement');
        await new Promise((resolve, reject) => {
          waiting = { resolve, reject };
          try { send(frame(Kind.data, bytes.subarray(offset, offset + CHUNK_BYTES))); }
          catch (error) { waiting = undefined; reject(error); }
        });
      }
    },
    acknowledge() {
      if (!waiting) throw new Error('Unexpected relay acknowledgement');
      const { resolve } = waiting;
      waiting = undefined;
      resolve();
    },
    abort(error) {
      failure = error;
      const pending = waiting;
      waiting = undefined;
      pending?.reject(error);
    },
  };
}

module.exports = { relaySender };
