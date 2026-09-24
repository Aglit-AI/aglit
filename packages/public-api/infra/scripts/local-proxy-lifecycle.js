'use strict';

const DEFAULT_UPSTREAM_TIMEOUT_MS = 20_000;

function resolveUpstreamTimeoutMs(options = {}) {
  if (Object.prototype.hasOwnProperty.call(options, 'timeoutMs')) {
    const explicit = Number(options.timeoutMs);
    return Number.isFinite(explicit) && explicit > 0 ? explicit : 0;
  }
  const fromEnv = Number(process.env.AGLIT_LOCAL_PROXY_UPSTREAM_TIMEOUT_MS);
  if (Number.isFinite(fromEnv) && fromEnv >= 0) return fromEnv;
  return DEFAULT_UPSTREAM_TIMEOUT_MS;
}

// A pipe provides backpressure, but does not own the lifetime of its peer.
// In particular an abandoned SSE response can leave an upstream paused forever.
// Inactivity timeout covers the other direction: an upstream that accepts and
// never writes. Live streams reset the timer on each chunk.
function bindHttpProxyLifecycle(request, response, upstreamRequest, options = {}) {
  let upstreamResponse;
  const closeUpstream = () => {
    upstreamResponse?.destroy();
    upstreamRequest.destroy();
  };
  request.once('aborted', closeUpstream);
  response.once('close', closeUpstream);
  upstreamRequest.once('response', incoming => {
    upstreamResponse = incoming;
    if (response.destroyed) {
      closeUpstream();
      return;
    }
    incoming.once('error', () => response.destroy());
    incoming.once('aborted', () => response.destroy());
  });
  const timeoutMs = resolveUpstreamTimeoutMs(options);
  if (timeoutMs > 0 && typeof upstreamRequest.setTimeout === 'function') {
    upstreamRequest.setTimeout(timeoutMs, () => {
      if (!response.headersSent && !response.writableEnded && !response.destroyed) {
        response.writeHead(504, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        });
        response.end(
          JSON.stringify({
            error: 'Local proxy upstream timed out',
            timeoutMs,
          })
        );
      }
      closeUpstream();
    });
  }
  if (request.aborted || response.destroyed) closeUpstream();
}

function bindUpgradeProxyLifecycle(client, upstream, options = {}) {
  const closeBoth = () => {
    client.destroy();
    upstream.destroy();
  };
  const timeoutMs = resolveUpstreamTimeoutMs(options);
  // The timer covers connection setup only. A connected stream stays open.
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          closeBoth();
        }, timeoutMs)
      : null;
  timer?.unref?.();
  const clearConnectTimeout = () => {
    if (timer) clearTimeout(timer);
  };
  if (upstream.readyState === 'open') clearConnectTimeout();
  else upstream.once('connect', clearConnectTimeout);
  // Register before connect: the client can disappear during upstream setup.
  for (const socket of [client, upstream]) {
    socket.once('error', closeBoth);
    socket.once('close', closeBoth);
    socket.once('end', closeBoth);
  }
  if (client.destroyed || upstream.destroyed) closeBoth();
}

module.exports = {
  bindHttpProxyLifecycle,
  bindUpgradeProxyLifecycle,
  resolveUpstreamTimeoutMs,
};
