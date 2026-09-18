'use strict';

// Development transport configuration only. Authorization remains in the normal
// Worker and destination runtime; no credentials or task records are copied.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { execFileSync, spawn } = require('node:child_process');
const { ISOLATED_DEV_PORTS } = require('../../../desktop-app/scripts/dev-user-data');
const FIRST_DEV_PORT = Number(ISOLATED_DEV_PORTS.SERVER_PORT);

function readDevelopmentSquad(filename, registry, localDeviceId) {
  if (!filename) return null;
  const config = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (!Array.isArray(config.devices) || !config.devices.length) {
    throw new Error('Development Squad requires a nonempty devices array');
  }
  const ids = new Set();
  const origins = new Set();
  for (const target of config.devices) {
    const device = registry.find(entry => entry.deviceId === target.deviceId);
    if (
      !device?.deviceIdentity?.publicKey ||
      device.remoteAccess?.enabled === false ||
      ids.has(target.deviceId)
    ) {
      throw new Error('Development Squad requires unique registered managed devices');
    }
    const url = new URL(target.origin);
    if (
      url.protocol !== 'http:' ||
      url.hostname !== '127.0.0.1' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      Number(url.port) < FIRST_DEV_PORT ||
      origins.has(url.origin)
    ) {
      throw new Error(
        `Development targets require unique loopback HTTP origins in the isolated dev port range (${FIRST_DEV_PORT}–65535)`
      );
    }
    target.origin = url.origin;
    if (target.ssh) {
      const { destination, jump, hostKeyAlias, remotePort, publicApiPort, webProxyPort } =
        target.ssh;
      if (
        typeof destination !== 'string' ||
        !/^[\w.@:-]+$/.test(destination) ||
        destination.startsWith('-') ||
        (jump !== undefined &&
          (typeof jump !== 'string' || !/^[\w.@:-]+$/.test(jump) || jump.startsWith('-'))) ||
        (hostKeyAlias !== undefined && !/^[\w.-]+$/.test(hostKeyAlias)) ||
        !Number.isInteger(remotePort) ||
        remotePort < FIRST_DEV_PORT ||
        remotePort > 65535 ||
        !Number.isInteger(publicApiPort) ||
        publicApiPort < FIRST_DEV_PORT ||
        publicApiPort > 65535 ||
        (webProxyPort !== undefined &&
          (!Number.isInteger(webProxyPort) ||
            webProxyPort < 1024 ||
            webProxyPort > 65535 ||
            webProxyPort === remotePort ||
            webProxyPort === publicApiPort))
      ) {
        throw new Error('Invalid development SSH transport configuration');
      }
    }
    ids.add(target.deviceId);
    origins.add(url.origin);
  }
  if (!localDeviceId || !ids.has(localDeviceId)) {
    throw new Error('Development Squad must include the coordinator’s verified local device');
  }
  return config;
}

function registerDevelopmentSquad(config, registry, packageDir, persistPath) {
  const now = new Date().toISOString();
  // Overwrite every managed alias locally, including removed targets, so a stale
  // previous development registration cannot silently remain reachable.
  const entries = registry
    .filter(device => device.deviceIdentity?.publicKey)
    .map(device => {
      const target = config.devices.find(entry => entry.deviceId === device.deviceId);
      const publicKey = device.deviceIdentity.publicKey;
      const subdomainHash = `${device.deviceId}-api`;
      return {
        key: subdomainHash,
        value: JSON.stringify({
          subdomainHash,
          publicKey,
          publicKeyFingerprint: crypto
            .createHash('sha256')
            .update(crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' }))
            .digest('hex'),
          allowedAgents: [],
          registeredAt: now,
          accessCount: 0,
          verificationMethod: 'rsa-sha256',
          managedByRegistry: true,
          routeKind: 'tunnel',
          status: target ? 'active' : 'suspended',
          mcpServerInfo: {
            localPort: target ? Number(new URL(target.origin).port) : 0,
            tunnelUrl: target?.origin || '',
            tunnelStartedAt: now,
            tunnelStatus: target ? 'active' : 'inactive',
          },
        }),
      };
    });
  const dir = path.resolve(packageDir, persistPath);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `development-squad-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify(entries), { mode: 0o600 });
  try {
    const wrangler = path.join(
      path.dirname(require.resolve('wrangler/package.json', { paths: [packageDir] })),
      'bin/wrangler.js'
    );
    execFileSync(
      process.execPath,
      [
        wrangler,
        'kv',
        'bulk',
        'put',
        file,
        '--binding',
        'SUBDOMAIN_REGISTRY',
        '--config',
        'wrangler-subdomain-proxy.toml',
        '--local',
        '--persist-to',
        persistPath,
      ],
      { cwd: packageDir, stdio: 'pipe', timeout: 60000 }
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
}

async function assertDevelopmentSquadForwardPortsAvailable(config) {
  for (const target of config.devices.filter(entry => entry.ssh)) {
    const port = Number(new URL(target.origin).port);
    await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', error =>
        reject(
          new Error(
            `Development forward for ${target.deviceId} cannot bind 127.0.0.1:${port}: ${error.code}. ` +
              'Choose a free forwarding port or reuse its known owner; no existing process was stopped.'
          )
        )
      );
      server.listen(port, '127.0.0.1', () => server.close(resolve));
    });
  }
}

function startDevelopmentSquadTransports(config, publicApiPort, webProxyPort) {
  const children = new Set();
  let stopped = false;
  for (const target of config.devices.filter(entry => entry.ssh)) {
    const ssh = target.ssh;
    const args = [
      '-NT',
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'ExitOnForwardFailure=yes',
    ];
    if (ssh.jump) args.push('-J', ssh.jump);
    if (ssh.hostKeyAlias) args.push('-o', `HostKeyAlias=${ssh.hostKeyAlias}`);
    args.push(
      '-L',
      `127.0.0.1:${new URL(target.origin).port}:127.0.0.1:${ssh.remotePort}`,
      '-R',
      `127.0.0.1:${ssh.publicApiPort}:127.0.0.1:${publicApiPort}`
    );
    if (ssh.webProxyPort !== undefined) {
      args.push('-R', `127.0.0.1:${ssh.webProxyPort}:127.0.0.1:${webProxyPort}`);
    }
    args.push(ssh.destination);
    const child = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    children.add(child);
    child.stderr.on('data', data => process.stderr.write(`[dev-squad ${target.deviceId}] ${data}`));
    child.on('error', error => console.error(`[dev-squad] ${error.message}`));
    child.once('close', () => {
      children.delete(child);
      if (!stopped)
        console.error(
          `[dev-squad ${target.deviceId}] SSH transport closed; development target is unavailable. Restore the connection and restart the dev coordinator.`
        );
    });
  }
  return () => {
    stopped = true;
    for (const child of children) child.kill('SIGTERM');
  };
}

module.exports = {
  readDevelopmentSquad,
  registerDevelopmentSquad,
  assertDevelopmentSquadForwardPortsAvailable,
  startDevelopmentSquadTransports,
};
