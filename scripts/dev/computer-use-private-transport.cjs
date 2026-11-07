"use strict";
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

// An explicit private origin is a request to serve this source profile's existing
// authenticated remote server. Never alter other routes, enable Funnel, or enroll
// a Tailscale account. Native/account approvals remain in the application.
function ensurePrivateDevelopmentTransport({receipt, origin, env = process.env}) {
  if (!origin) return null;
  const url = new URL(origin);
  if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw Error('Private development transport requires an exact HTTPS Tailscale origin');
  const port = Number(url.port || 443);
  const remotePort = Number(env.AGLIT_DEV_REMOTE_ACCESS_SERVER_PORT || env.REMOTE_ACCESS_SERVER_PORT || receipt.ports[0] + 1);
  if (!Number.isSafeInteger(remotePort) || !receipt.ports.includes(remotePort))
    throw Error('Private development transport must target this source profile remote-access port');
  const candidates = process.platform === 'win32'
    ? [path.join(env.ProgramFiles || 'C:/Program Files', 'Tailscale', 'tailscale.exe')]
    : ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/usr/bin/tailscale'];
  const binary = candidates.find(candidate => fs.existsSync(candidate));
  if (!binary) throw Error('Tailscale is required for the configured private development origin; install/sign in normally or remove that explicit origin');
  // The macOS app binary otherwise infers GUI mode in launchd's shell-free environment.
  // https://tailscale.com/docs/reference/tailscale-cli?tab=macos
  const cliEnvironment = {...env, ...(process.platform === 'darwin' ? {TAILSCALE_BE_CLI:'1'} : {})};
  const run = args => {
    try { return execFileSync(binary, args, {env:cliEnvironment, encoding:'utf8', timeout:15000, maxBuffer:1024*1024, windowsHide:true, input:''}); }
    catch { throw Error('Private development transport command failed; check Tailscale sign-in and Serve permissions on this original host'); }
  };
  const read = args => {
    const output = run(args);
    try {
      const value = JSON.parse(output);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
      return value;
    } catch { throw Error('Tailscale returned an invalid response; check its CLI mode and signed-in state'); }
  };
  const status = read(['status', '--json']);
  if (status.BackendState !== 'Running' || status.Self?.Online !== true ||
      status.Self?.DNSName?.replace(/\.$/, '') !== url.hostname)
    throw Error('Private development origin does not match this online original Tailscale host');
  const host = `${url.hostname}:${port}`;
  const target = `http://127.0.0.1:${remotePort}`;
  const inspect = config => {
    if (config.AllowFunnel?.[host]) throw Error('Public Funnel is not a private development transport');
    const tcp = config.TCP?.[String(port)];
    const web = config.Web?.[host];
    const handler = web?.Handlers?.['/'];
    if (!tcp && !web) return false;
    if (tcp?.HTTPS !== true || tcp.TCPForward || tcp.TerminateTLS ||
        !handler || Object.keys(handler).length !== 1 || handler.Proxy !== target)
      throw Error('Configured private development port already serves a different route; existing service was preserved');
    return true;
  };
  const present = inspect(read(['serve', 'status', '--json']));
  if (!present) {
    run(['serve', '--bg', `--https=${port}`, target]);
    if (!inspect(read(['serve', 'status', '--json'])))
      throw Error('Private development forwarding did not persist');
  }
  return {origin:url.origin, target, changed:!present};
}
module.exports = {ensurePrivateDevelopmentTransport};
