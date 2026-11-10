"use strict";
const {ensureTailscaleTransport} = require('../../packages/desktop-app/shared/tailscale-private-transport.cjs');

function ensurePrivateDevelopmentTransport({receipt, origin, env = process.env}) {
  if (!origin) return null;
  const remotePort = Number(env.AGLIT_DEV_REMOTE_ACCESS_SERVER_PORT || env.REMOTE_ACCESS_SERVER_PORT || receipt.ports[0] + 1);
  if (!receipt.ports.includes(remotePort))
    throw Error('Private development transport must target this source profile remote-access port');
  return ensureTailscaleTransport({origin, remotePort, env});
}
module.exports = {ensurePrivateDevelopmentTransport};
