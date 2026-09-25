'use strict';
const net = require('node:net');
function readDeviceProxyConfig(env = process.env) {
  const host = env.AGLIT_DEV_DEVICE_PROXY_LISTEN;
  const peer = env.AGLIT_DEV_DEVICE_PROXY_PEER;
  if (!host && !peer && !env.AGLIT_DEV_DEVICE_PROXY_PORT) return null;
  if (
    !net.isIPv4(host || '') ||
    !net.isIPv4(peer || '') ||
    host === '0.0.0.0' ||
    peer === '0.0.0.0'
  ) {
    throw new Error('Device proxy requires explicit nonwildcard IPv4 listen and peer addresses');
  }
  const parsePort = value => {
    if (!/^\d+$/.test(String(value)))
      throw new Error('Device proxy ports must be decimal integers');
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      throw new Error('Device proxy requires unprivileged ports');
    return port;
  };
  const port = parsePort(env.AGLIT_DEV_DEVICE_PROXY_PORT || '64443');
  const upstream = parsePort(env.AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT || '8788');
  if (port === upstream) throw new Error('Device proxy must use a separate listener port');
  return { host, peer, port, upstream };
}
async function checkDeviceProxy(config) {
  if (!config) return false;
  const http = require('node:http');
  return new Promise(resolve => {
    const request = http.get(
      { host: config.host, port: config.port, path: '/aglit-local-dev.pac' },
      response => {
        let body = '';
        response.on('data', chunk => {
          body += chunk;
          if (body.length > 4096) request.destroy();
        });
        response.on('end', () =>
          resolve(
            response.statusCode === 200 &&
              response.headers['x-aglit-device-proxy-peer'] === config.peer &&
              body ===
                `function FindProxyForURL(url, host) { return host === "console.aglit.app" ? "PROXY ${config.host}:${config.port}" : "DIRECT"; }\n`
          )
        );
      }
    );
    request.setTimeout(1500, () => request.destroy());
    request.on('error', () => resolve(false));
  });
}
if (require.main === module) {
  (async () => {
    try {
      const config = readDeviceProxyConfig();
      if (process.argv.includes('--check')) {
        process.exitCode = (await checkDeviceProxy(config)) ? 0 : 1;
        return;
      }
      console.log(
        config ? `${config.host} ${config.port} ${config.peer} ${config.upstream}` : 'disabled'
      );
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  })();
}
module.exports = { readDeviceProxyConfig, checkDeviceProxy };
