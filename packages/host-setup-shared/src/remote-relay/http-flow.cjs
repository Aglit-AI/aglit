const { CHUNK_BYTES, Kind, frame } = require('./http-frames.cjs');

// Frames a receiver accepts before acknowledging the first. A peer that does not announce a
// window is an older version: it closes the relay on a second unacknowledged frame, so it gets one.
const RELAY_WINDOW = 16;
const WINDOW_HEADER = 'x-aglit-relay-window';

function relayWindow(value) {
  const window = Number(value);
  return Number.isInteger(window) && window >= 1 ? Math.min(window, RELAY_WINDOW) : 1;
}

function relaySender(send, window = 1) {
  const sentAt = [];
  let waiting;
  let failure;
  let pieces = 0, totalMs = 0, maxMs = 0;

  // One writer per direction, so at most one caller waits for room.
  function until(limit) {
    if (failure) return Promise.reject(failure);
    if (sentAt.length <= limit) return Promise.resolve();
    if (waiting) return Promise.reject(new Error('Relay sender already awaiting acknowledgement'));
    return new Promise((resolve, reject) => { waiting = { limit, resolve, reject }; });
  }

  return {
    async write(bytes) {
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
        await until(window - 1);
        send(frame(Kind.data, bytes.subarray(offset, offset + CHUNK_BYTES)));
        sentAt.push(Date.now());
      }
    },
    /** Resolves once every frame is acknowledged. Required before `end`. */
    drain() { return until(0); },
    acknowledge() {
      if (!sentAt.length) throw new Error('Unexpected relay acknowledgement');
      const elapsed = Date.now() - sentAt.shift();
      pieces += 1; totalMs += elapsed; maxMs = Math.max(maxMs, elapsed);
      if (!waiting || sentAt.length > waiting.limit) return;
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
    /** How long each piece took from sending to acknowledgement. */
    timing() {
      return { window, pieces, averageAckMs: pieces ? Math.round(totalMs / pieces) : 0, maxAckMs: maxMs };
    },
  };
}

module.exports = { RELAY_WINDOW, WINDOW_HEADER, relayWindow, relaySender };
