'use strict';

// Internal entry point for the original storage device's service manager.
const { setTimeout: delay } = require('node:timers/promises');
const { startEngine } = require('./server-engine.cjs');
const { tailnetCertificate, startEngineTls, startTailnetRoute } = require('./server-engine-tls.cjs');
const { privateText } = require('./server-profile-file.cjs');

async function maintainRoute({ engine, directory, tailscaleBinary, signal, ready }) {
  const endpoint = new URL(engine.publicEndpoint);
  let retryMs = 1000;
  while (!signal.aborted) {
    let certificate, gateway, route;
    try {
      certificate = await tailnetCertificate({ directory, tailscaleBinary, hostname: endpoint.hostname });
      signal.throwIfAborted();
      gateway = await startEngineTls({ engine, ...certificate });
      route = await startTailnetRoute({ engine, gateway, tailscaleBinary, signal });
      const url = new URL('/actors/names?namespace=default', route.endpoint);
      const probe = async headers => {
        const response = await fetch(url, { headers, redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
        await response.body?.cancel();
        return response.status;
      };
      if (![401, 403].includes(await probe({})) ||
          await probe({ authorization: 'Bearer ' + privateText(engine.tokenFile).trim() }) !== 200)
        throw Error('Private engine readiness or authentication failed.');
      signal.throwIfAborted();
      ready();
      retryMs = 1000;
      await route.closed;
    } catch (error) {
      if (!signal.aborted) console.error('Private engine route unavailable; retrying.');
    } finally {
      // Stop the owned route before removing its TLS listener and certificate.
      try { await route?.stop(); }
      finally {
        try { await gateway?.stop(); }
        finally { await certificate?.dispose(); }
      }
    }
    if (!signal.aborted) {
      console.error('Reconnecting private engine route in ' + retryMs + 'ms.');
      await delay(retryMs, undefined, { signal });
      retryMs = Math.min(retryMs * 2, 30000);
    }
  }
}

async function superviseEngine({ directory, engineBinary, publicEndpoint, tailscaleBinary, signal, ready }) {
  if (signal.aborted) return;
  const engine = await startEngine({ directory, engineBinary, publicEndpoint, signal });
  const exited = new AbortController();
  void engine.closed.then(() => exited.abort());
  const lifetime = AbortSignal.any([signal, exited.signal]);
  try {
    await maintainRoute({ engine, directory, tailscaleBinary, signal: lifetime, ready });
  } catch (error) {
    if (!lifetime.aborted) throw error;
  } finally {
    await engine.stop();
  }
  if (!signal.aborted) throw Error('The owned engine stopped unexpectedly.');
}

if (require.main === module) {
  const [directory, engineBinary, publicEndpoint, tailscaleBinary, ...extra] = process.argv.slice(2);
  if (!tailscaleBinary || extra.length || !process.getuid) {
    console.error('Original storage directory, engine binary, engine origin and Tailscale binary required.');
    process.exitCode = 1;
  } else {
    process.umask(0o077);
    // The macOS app bundle chooses CLI mode when a shell level is present.
    // launchd does not supply one; avoid attempting to start the GUI from a service.
    if (process.platform === 'darwin') process.env.SHLVL ||= '1';
    const controller = new AbortController();
    const shutdown = () => controller.abort();
    const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'];
    for (const name of signals) process.once(name, shutdown);
    superviseEngine({ directory, engineBinary, publicEndpoint, tailscaleBinary,
      signal: controller.signal, ready: () => console.log('Private OpenOrange engine ready.') })
      .catch(error => {
        if (controller.signal.aborted && error.name === 'AbortError') return;
        console.error('Private OpenOrange supervisor stopped: ' + (error.code || error.message));
        process.exitCode = 1;
      }).finally(() => { for (const name of signals) process.removeListener(name, shutdown); });
  }
}

module.exports = { superviseEngine };
