#!/usr/bin/env node
'use strict';

/**
 * Fast, non-interactive check that https://console.aglit.app can be served locally.
 * Full one-time machine setup remains `pnpm run dev:setup-aglit-dev`.
 */

const net = require('net');
const { spawnSync } = require('child_process');
const { resolveLocalDevTlsCerts } = require('./local-aglit-dev-certs');

function canConnect(port, host = '127.0.0.1') {
  return new Promise(resolve => {
    const socket = net.connect({ port, host });
    const finish = ok => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(400);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function main() {
  const certs = resolveLocalDevTlsCerts();
  if (!certs) {
    console.warn('[local-dev] HTTPS certificates are missing. Run: pnpm run dev:setup-aglit-dev');
  } else {
    console.log(`[local-dev] HTTPS certs ready (${certs.certPath})`);
  }

  if (process.platform !== 'darwin') {
    return;
  }

  if (await canConnect(443)) {
    console.log('[local-dev] https://console.aglit.app (:443) is listening');
    return;
  }

  console.warn(
    '[local-dev] :443 is not listening; attempting to kickstart the local HTTPS forwarder...'
  );
  const kick = spawnSync(
    'sudo',
    ['-n', 'launchctl', 'kickstart', '-k', 'system/com.aglit.local-dev-https'],
    { encoding: 'utf8' }
  );
  if (kick.status === 0 && (await canConnect(443))) {
    console.log('[local-dev] Restarted com.aglit.local-dev-https; :443 is listening');
    return;
  }

  console.warn(
    [
      '[local-dev] https://console.aglit.app needs the privileged :443 forwarder.',
      'Run: pnpm run dev:setup-aglit-dev',
    ].join(' ')
  );
}

main().catch(error => {
  console.warn(`[local-dev] ${error instanceof Error ? error.message : String(error)}`);
});
