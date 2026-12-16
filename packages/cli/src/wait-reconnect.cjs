'use strict';

// A Desktop update restarts the runtime. Its event streams end ("terminated") and its
// endpoints refuse requests for a few seconds. Chat waits reconnect through that window
// instead of failing, but still report a runtime that stays unreachable.
const UNREACHABLE_LIMIT_MS = 90_000;

function reconnectPolicy(signal, limitMs = UNREACHABLE_LIMIT_MS) {
  let since = null, attempts = 0, announced = false;
  return {
    connected() {
      since = null;
      attempts = 0;
      announced = false;
    },
    async after(error) {
      since ??= Date.now();
      if (Date.now() - since >= limitMs) throw error;
      if (!announced) {
        announced = true;
        const reason = String(error?.message || error).replace(/[\r\n]+/g, ' ').slice(0, 200);
        process.stderr.write('aglit: lost the chat runtime (' + reason + '); reconnecting…\n');
      }
      const delay = Math.min(5_000, 500 * 2 ** attempts++);
      if (signal.aborted) return;
      await new Promise(resolve => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, delay);
        signal.addEventListener('abort', done, {once: true});
      });
    },
  };
}

module.exports = {reconnectPolicy, UNREACHABLE_LIMIT_MS};
