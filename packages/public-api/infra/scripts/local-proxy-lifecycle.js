'use strict';

// A pipe provides backpressure, but does not own the lifetime of its peer.
// In particular an abandoned SSE response can leave an upstream paused forever.
function bindHttpProxyLifecycle(request, response, upstreamRequest) {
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
  if (request.aborted || response.destroyed) closeUpstream();
}

function bindUpgradeProxyLifecycle(client, upstream) {
  const closeBoth = () => {
    client.destroy();
    upstream.destroy();
  };
  // Register before connect: the client can disappear during upstream setup.
  for (const socket of [client, upstream]) {
    socket.once('error', closeBoth);
    socket.once('close', closeBoth);
    socket.once('end', closeBoth);
  }
  if (client.destroyed || upstream.destroyed) closeBoth();
}

module.exports = { bindHttpProxyLifecycle, bindUpgradeProxyLifecycle };
