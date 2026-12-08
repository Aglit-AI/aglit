"use strict";
const fs = require('node:fs');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const execFileAsync = promisify(execFile);

function tailscaleCli(env) {
  const candidates = process.platform === 'win32'
    ? [path.join(env.ProgramFiles || 'C:/Program Files', 'Tailscale', 'tailscale.exe')]
    : ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/usr/bin/tailscale'];
  const binary = candidates.find(candidate => fs.existsSync(candidate));
  if (!binary) throw Error('Tailscale is required for the configured private development origin; install/sign in normally or remove that explicit origin');
  // The macOS app binary otherwise infers GUI mode in launchd's shell-free environment.
  // https://tailscale.com/docs/reference/tailscale-cli?tab=macos
  const cliEnvironment = {...env, ...(process.platform === 'darwin' ? {TAILSCALE_BE_CLI:'1'} : {})};
  const run = async args => {
    try {
      const {stdout} = await execFileAsync(binary, args, {
        env:cliEnvironment, encoding:'utf8', timeout:15000, maxBuffer:1024*1024, windowsHide:true,
      });
      return stdout;
    } catch {
      throw Error('Tailscale Serve failed. Check Tailscale sign-in, HTTPS, and local Serve permissions');
    }
  };
  // Windows tailscale.exe can prefix piped stdout with a BOM or a version warning line;
  // parse the JSON object itself rather than requiring the whole stream to be JSON.
  const read = output => {
    const text = String(output ?? '').replace(/^﻿/, '').trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    try {
      const value = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
      return value;
    } catch {
      const shape = `length ${text.length}, starts ${JSON.stringify(text.slice(0, 24).replace(/[^\x20-\x7e]/g, '?'))}`;
      throw Error(`Tailscale returned an invalid response (${shape}); check its CLI mode and signed-in state`);
    }
  };
  return {run, read};
}

async function readTailscaleHost(cli = tailscaleCli(process.env)) {
  const status = cli.read(await cli.run(['status', '--json']));
  const dnsName = status.Self?.DNSName?.replace(/\.$/, '');
  // Self.Online tracks the coordination server and flickers on relayed (DERP) networks while
  // the tailnet keeps carrying traffic. Treating that flicker as signed out took the device's
  // private route, and every model account behind it, offline. Running + a tailnet name is enough.
  if (status.BackendState !== 'Running' || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(dnsName || ''))
    throw Error('Sign in to Tailscale on this computer before enabling Anywhere Access');
  return dnsName;
}

async function ensureTailscaleTransport({origin, tailnet, port, remotePort, env = process.env}) {
  if (!Number.isSafeInteger(remotePort) || remotePort < 1024 || remotePort > 65535)
    throw Error('Invalid Aglit remote access port');
  const cli = tailscaleCli(env);
  const dnsName = await readTailscaleHost(cli);
  const url = new URL(origin || `https://${dnsName}:${port}`);
  if (url.protocol !== 'https:' || url.hostname !== dnsName ||
      (tailnet && dnsName.slice(dnsName.indexOf('.') + 1) !== tailnet) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw Error('This computer is not on the Tailscale network configured by the Aglit server');
  port = Number(url.port || 443);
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
  const present = inspect(cli.read(await cli.run(['serve', 'status', '--json'])));
  if (!present) {
    await cli.run(['serve', '--bg', `--https=${port}`, target]);
    if (!inspect(cli.read(await cli.run(['serve', 'status', '--json']))))
      throw Error('Private Tailscale forwarding did not persist');
  }
  return {origin:url.origin, target, changed:!present};
}
module.exports = {ensureTailscaleTransport, readTailscaleHost};
