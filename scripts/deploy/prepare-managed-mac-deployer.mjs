#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertDeployerDiskCapacity } from './managed-deployer-disk-budget.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const gitRoot = process.env.AGLIT_DEPLOY_SOURCE_GIT_ROOT?.trim() || repoRoot;
const registryPath = path.join(
  repoRoot,
  'packages/pipeline-app/data/managed-device-registry.json'
);
const desktopDir = path.join(repoRoot, 'packages/desktop-app');
const args = process.argv.slice(2);
const valueAfter = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : '');
const deviceId = valueAfter('--device-id');
const hostId = valueAfter('--host-id');
const noInstall = args.includes('--no-install');
const requirePnpm12 = args.includes('--require-pnpm12');
const requireSigning = args.includes('--require-signing');
const sealedPayloadOnly = args.includes('--sealed-payload-only');
const jumpHost = process.env.AGLIT_MANAGED_SSH_JUMP_HOST?.trim();
const sshRouteArgs = jumpHost ? ['-J', jumpHost] : [];

const run = (command, commandArgs, options = {}) =>
  spawnSync(command, commandArgs, {
    cwd: options.cwd || repoRoot,
    encoding: 'utf8',
    timeout: options.timeout || 30_000,
    stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
    env: options.env || process.env,
  });
const checked = (label, command, commandArgs, options = {}) => {
  const result = run(command, commandArgs, options);
  if (result.status !== 0) {
    throw new Error(
      `${label} failed: ${String(result.stderr || result.error?.message || 'unknown error')
        .trim()
        .slice(0, 600)}`
    );
  }
  return result;
};

try {
  if (sealedPayloadOnly && (!noInstall || !args.includes('--runtime-delta')
      || requireSigning || requirePnpm12)) {
    throw new Error('--sealed-payload-only requires --no-install --runtime-delta and cannot prepare signing or pnpm.');
  }
  if (Boolean(deviceId) === Boolean(hostId)) {
    throw new Error('Specify exactly one of --device-id or --host-id.');
  }
  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  const selected = registry.filter(
    device =>
      device.platform === 'mac' &&
      device.rolloutEnabled === true &&
      (deviceId ? device.deviceId === deviceId : (device.rolloutHostDns || device.dns) === hostId)
  );
  if (selected.length === 0) throw new Error('No enabled managed Mac matches this target.');

  const freeBytes = fs.statfsSync(repoRoot).bavail * fs.statfsSync(repoRoot).bsize;
  assertDeployerDiskCapacity(freeBytes, {
    sealedPayloadOnly,
    runtimeDelta: args.includes('--runtime-delta') && noInstall,
    dependenciesReady: fs.existsSync(path.join(repoRoot, 'node_modules')),
  });

  if (requireSigning) {
    const identities = checked('Code signing identity check', 'security', [
      'find-identity',
      '-v',
      '-p',
      'codesigning',
    ]).stdout;
    if (!identities.includes('Developer ID Application: Aglit AI, Inc. (8DVJD3J343)')) {
      throw new Error('Aglit Developer ID signing identity is unavailable on this deployer.');
    }
  }

  for (const device of selected) {
    const host = device.rolloutHostDns || device.dns;
    const user = host.startsWith('allens-') ? 'allen' : 'aglit';
    checked(`SSH transport to ${host}`, 'ssh', [
      ...sshRouteArgs,
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=15',
      `${user}@${host}`,
      'true',
    ]);
    // resolve-mac verifies the registered fingerprint and restores the exact
    // existing key from the guest or the deployer Keychain. Its JSON contains a private
    // key, so discard stdout entirely.
    checked(
      `Managed identity for ${device.deviceId}`,
      process.execPath,
      [
        '--experimental-strip-types',
        path.join(repoRoot, 'scripts/deploy/managed-device-registry.mts'),
        'resolve-mac',
        '--registry',
        registryPath,
        '--device-id',
        device.deviceId,
      ],
      { timeout: 120_000, stdio: ['ignore', 'ignore', 'pipe'] }
    );
  }

  if (!sealedPayloadOnly) {
    const shallow = checked('Git history check', 'git', [
      'rev-parse',
      '--is-shallow-repository',
    ], { cwd: gitRoot }).stdout.trim();
    if (shallow === 'true') {
      checked(
        'Fetch complete Git history',
        'git',
        ['-c', 'gc.auto=0', 'fetch', '--unshallow', '--filter=blob:none', 'origin'],
        { cwd: gitRoot, timeout: 300_000 }
      );
      if (
        checked('Git history check', 'git', [
          'rev-parse',
          '--is-shallow-repository',
        ], { cwd: gitRoot }).stdout.trim() !== 'false'
      ) {
        throw new Error('Git history is still shallow after fetch.');
      }
    }

    const pnpmArgs = ['exec', '--yes', '--package=pnpm@12.6.0', '--', 'pnpm'];
    if (requirePnpm12 && run('pnpm', ['--version']).stdout?.trim() !== '12.6.0') {
      throw new Error(
        'Managed Mac deploy requires pnpm 12.6.0 in PATH. Run bootstrap or launch deploy through npm exec --package=pnpm@12.6.0.'
      );
    }
    const listArgs = [...pnpmArgs, 'list', '--prod', '--json', '--depth', 'Infinity'];
    // Cold npm exec and large dependency walks can exceed a minute on the
    // single-worker managed deployer. Keep the same check with a bounded budget.
    const listOptions = { cwd: desktopDir, timeout: 180_000, stdio: ['ignore', 'ignore', 'pipe'] };
    const dependencyCheck = run('npm', listArgs, listOptions);
    if (dependencyCheck.status !== 0) {
      if (noInstall)
        throw new Error(
          `Workspace dependency verification failed (status=${dependencyCheck.status}, signal=${dependencyCheck.signal || 'none'}): ${String(dependencyCheck.error?.message || dependencyCheck.stderr || 'unknown error').trim().slice(0, 600)}. Run managed Mac bootstrap only if dependencies are missing.`
        );
      checked(
        'Install pinned workspace dependencies',
        'npm',
        [...pnpmArgs, 'install', '--frozen-lockfile'],
        {
          timeout: 900_000,
          stdio: 'inherit',
          env: { ...process.env, CI: '1' },
        }
      );
      checked('Verify installed workspace dependencies', 'npm', listArgs, listOptions);
    }

  } else {
    console.log('Verified-artifact adapter preflight: no source dependency walk, history fetch or private signing identity required.');
  }

  console.log(`Managed Mac deployer ready: ${selected.map(device => device.deviceId).join(', ')}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
