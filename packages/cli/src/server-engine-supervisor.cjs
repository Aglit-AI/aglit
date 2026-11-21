'use strict';

// Internal entry point for the original storage device's service manager.
const fs = require('node:fs');
const { once } = require('node:events');
const { startEngine } = require('./server-engine.cjs');
const { tailnetCertificate, startEngineTls, startTailnetRoute } = require('./server-engine-tls.cjs');
const { privateText } = require('./server-profile-file.cjs');

async function superviseEngine({ directory, engineBinary, publicEndpoint, tailscaleBinary, signal, ready }) {
  const endpoint = new URL(publicEndpoint);
  if (signal.aborted) return;
  const shutdown = once(signal, 'abort');
  let engine, certificate, gateway, route;
  try {
    engine = await startEngine({ directory, engineBinary, publicEndpoint, signal });
    signal.throwIfAborted();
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
    const refused = await probe({});
    const accepted = await probe({ authorization: 'Bearer ' + privateText(engine.tokenFile).trim() });
    if (![401, 403].includes(refused) || accepted !== 200)
      throw Error('Private engine readiness or authentication failed.');
    ready();
    await Promise.race([shutdown, engine.closed, route.closed]);
    if (!signal.aborted) throw Error('The owned engine or private route stopped unexpectedly.');
  } finally {
    // Always attempt every owned cleanup. Never remove existing Serve routes.
    const failures = [];
    for (const stop of [route?.stop, gateway?.stop, engine?.stop, certificate?.dispose]) {
      try { await stop?.(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw Error('Private engine shutdown could not be verified.');
  }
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
