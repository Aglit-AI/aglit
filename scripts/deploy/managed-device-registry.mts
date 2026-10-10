#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  resolveIdentityRoot,
  restorePrivateKeyFromGuest,
  restorePrivateKeyFromSecret,
} from './managed-device-identity-secrets.mjs';

type Platform = 'mac' | 'win' | 'linux';
type RuntimeTarget = 'vm' | 'host';

type ManagedRegistryWorkspace = {
  slug: string;
  workspaceId?: string;
  companyId?: string;
  companyName?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  remoteAccessAllowedEmailPatternsOverride?: string[];
};

type ManagedRegistryDeviceIdentity = {
  publicKey?: string;
  publicKeyFingerprint?: string;
};

type ManagedRegistryIosDevice = {
  name?: string;
  udid?: string;
  bridgeUrl?: string;
  bundleId?: string;
  passcode?: string;
};

type ManagedRegistryMacosVmOptimizations = {
  disableWifiDaemon?: boolean;
};

type ManagedRegistryDevice = {
  productionDeployment?: boolean;
  sourceAccess?: 'engineering' | 'demo-only';
  deviceId?: string;
  deviceName: string;
  dns: string;
  rolloutHostDns?: string;
  tags?: string[];
  platform: Platform;
  runtimeTarget?: RuntimeTarget;
  rolloutEnabled?: boolean;
  emailTaskTriggers?: {
    enabled?: boolean;
  };
  vmName?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  remoteAccess?: {
    requireTwoFactor?: boolean;
  };
  workspaces?: ManagedRegistryWorkspace[];
  iosDevices?: ManagedRegistryIosDevice[];
  macosVmOptimizations?: ManagedRegistryMacosVmOptimizations;
  deviceIdentity?: ManagedRegistryDeviceIdentity;
};

const DEFAULT_HOST_USER = 'aglit';
const DEFAULT_REMOTE_PORT = 49118;

const normalizeString = (value: unknown): string =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

const normalizeStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(normalizeString).filter(Boolean) : [];

const normalizeWorkspaceIds = (device: ManagedRegistryDevice): string[] =>
  Array.from(
    new Set(
      (device.workspaces ?? [])
        .map(workspace => normalizeString(workspace.workspaceId))
        .filter(Boolean)
    )
  );

const normalizeIosDevices = (value: unknown): ManagedRegistryIosDevice[] =>
  Array.isArray(value)
    ? value
        .filter(entry => entry && typeof entry === 'object')
        .map(entry => entry as Record<string, unknown>)
        .map(entry => ({
          name: normalizeString(entry.name) || undefined,
          udid: normalizeString(entry.udid) || undefined,
          bridgeUrl: normalizeString(entry.bridgeUrl) || undefined,
          bundleId: normalizeString(entry.bundleId) || undefined,
          passcode: normalizeString(entry.passcode) || undefined,
        }))
        .filter(entry => entry.name || entry.udid || entry.bridgeUrl || entry.bundleId)
    : [];

const normalizeManagedRequireTwoFactor = (device: ManagedRegistryDevice): boolean =>
  device.remoteAccess?.requireTwoFactor === true;

const normalizeRuntimeTarget = (value: unknown): RuntimeTarget =>
  value === 'host' ? 'host' : 'vm';

const resolveRolloutHostDns = (device: ManagedRegistryDevice): string =>
  normalizeString(device.rolloutHostDns) || device.dns;

const resolveHostUser = (device: ManagedRegistryDevice): string =>
  device.platform === 'mac' && resolveRolloutHostDns(device).startsWith('allens-')
    ? 'allen'
    : device.platform === 'win' &&
        (resolveRolloutHostDns(device).startsWith('allens-windows.') ||
          resolveRolloutHostDns(device).startsWith('eglit.'))
      ? 'shiki'
      : DEFAULT_HOST_USER;

const normalizeDevice = (value: unknown): ManagedRegistryDevice | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const platform =
    record.platform === 'mac' || record.platform === 'win' || record.platform === 'linux'
      ? record.platform
      : null;
  const deviceName = normalizeString(record.deviceName);
  const dns = normalizeString(record.dns);
  const rolloutHostDns = normalizeString(record.rolloutHostDns);
  const rolloutEnabled = record.rolloutEnabled === true;
  const vmName = normalizeString(record.vmName);

  if (!platform || !deviceName || !dns) {
    return null;
  }

  return {
    deviceId: normalizeString(record.deviceId) || undefined,
    productionDeployment: record.productionDeployment === true,
    sourceAccess: record.sourceAccess === 'demo-only' ? 'demo-only' : undefined,
    deviceName,
    dns,
    rolloutHostDns: rolloutHostDns || undefined,
    tags: Array.isArray(record.tags) ? record.tags.map(normalizeString).filter(Boolean) : [],
    platform,
    runtimeTarget: normalizeRuntimeTarget(record.runtimeTarget),
    rolloutEnabled,
    emailTaskTriggers:
      record.emailTaskTriggers && typeof record.emailTaskTriggers === 'object'
        ? {
            enabled: (record.emailTaskTriggers as Record<string, unknown>).enabled === true,
          }
        : undefined,
    remoteAccess:
      record.remoteAccess && typeof record.remoteAccess === 'object'
        ? {
            requireTwoFactor:
              (record.remoteAccess as Record<string, unknown>).requireTwoFactor === true,
          }
        : undefined,
    vmName: vmName || undefined,
    remoteAccessAllowedEmailPatterns: normalizeStringArray(record.remoteAccessAllowedEmailPatterns),
    workspaces: Array.isArray(record.workspaces)
      ? (record.workspaces as ManagedRegistryWorkspace[])
      : [],
    iosDevices: normalizeIosDevices(record.iosDevices),
    macosVmOptimizations:
      record.macosVmOptimizations && typeof record.macosVmOptimizations === 'object'
        ? {
            disableWifiDaemon:
              (record.macosVmOptimizations as Record<string, unknown>).disableWifiDaemon === true,
          }
        : undefined,
    deviceIdentity:
      record.deviceIdentity && typeof record.deviceIdentity === 'object'
        ? (record.deviceIdentity as ManagedRegistryDeviceIdentity)
        : undefined,
  };
};

const readRegistry = (registryPath: string): ManagedRegistryDevice[] => {
  const raw = JSON.parse(fs.readFileSync(registryPath, 'utf8')) as unknown;
  if (!Array.isArray(raw)) {
    throw new Error(`Managed device registry is not an array: ${registryPath}`);
  }
  const registry = raw
    .map(entry => normalizeDevice(entry))
    .filter((entry): entry is ManagedRegistryDevice => Boolean(entry));

  for (const device of registry) {
    if (device.rolloutEnabled !== true || device.platform !== 'mac') {
      continue;
    }
    if (normalizeRuntimeTarget(device.runtimeTarget) === 'host') {
      throw new Error(
        `Managed ARM device "${device.deviceName}" must target a guest VM; runtimeTarget "host" is not supported.`
      );
    }
    if (!device.vmName) {
      throw new Error(
        `Managed ARM device "${device.deviceName}" must declare vmName for guest-VM deployment.`
      );
    }
  }

  return registry;
};

const allowSecretRestore = (): boolean =>
  process.env.AGLIT_MANAGED_DEVICE_IDENTITY_SECRET_RESTORE !== '0';

const derivePublicKeyFingerprint = (publicKeyPem: string): string => {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex');
};

const loadPrivateKeyBase64 = (device: ManagedRegistryDevice): string => {
  const deviceId = normalizeString(device.deviceId);
  const publicKey = normalizeString(device.deviceIdentity?.publicKey);
  const publicKeyFingerprint = normalizeString(device.deviceIdentity?.publicKeyFingerprint);
  if (!deviceId) {
    return '';
  }
  const privateKeyPath = path.join(resolveIdentityRoot(), deviceId, 'app-rsa-key.pem');
  let guestRestoreError = '';
  if (
    !fs.existsSync(privateKeyPath) &&
    (publicKey || publicKeyFingerprint) &&
    device.platform === 'mac' &&
    device.vmName
  ) {
    try {
      restorePrivateKeyFromGuest({
        deviceId,
        host: `${resolveHostUser(device)}@${resolveRolloutHostDns(device)}`,
        vmName: device.vmName,
        expectedPublicKey: publicKey,
        expectedPublicKeyFingerprint: publicKeyFingerprint,
        identityRoot: resolveIdentityRoot(),
      });
    } catch (error) {
      guestRestoreError = error instanceof Error ? error.message : String(error);
    }
  }
  let secretRestoreError = '';
  if (!fs.existsSync(privateKeyPath) && allowSecretRestore()) {
    try {
      restorePrivateKeyFromSecret({
        deviceId,
        expectedPublicKey: publicKey,
        expectedPublicKeyFingerprint: publicKeyFingerprint,
        identityRoot: resolveIdentityRoot(),
      });
    } catch (error) {
      secretRestoreError = error instanceof Error ? error.message : String(error);
    }
  }
  if (!fs.existsSync(privateKeyPath)) {
    if (publicKey || publicKeyFingerprint) {
      throw new Error(
        `Managed device "${deviceId}" has no verified local identity at ${privateKeyPath}. ` +
          [guestRestoreError, secretRestoreError].filter(Boolean).join(' ')
      );
    }
    return '';
  }

  const privateKeyPem = fs.readFileSync(privateKeyPath, 'utf8');
  const derivedPublicKey = crypto
    .createPublicKey(privateKeyPem)
    .export({ type: 'spki', format: 'pem' })
    .toString();
  const derivedFingerprint = derivePublicKeyFingerprint(derivedPublicKey);
  const registryPublicKeyFingerprint = publicKey ? derivePublicKeyFingerprint(publicKey) : '';
  const expectedFingerprint = publicKeyFingerprint || registryPublicKeyFingerprint;
  if (
    publicKeyFingerprint &&
    registryPublicKeyFingerprint &&
    publicKeyFingerprint !== registryPublicKeyFingerprint
  ) {
    throw new Error(
      `Managed device identity registry metadata mismatch for "${deviceId}". Regenerate with scripts/deploy/seed-managed-device-identities.mjs.`
    );
  }
  if (expectedFingerprint && expectedFingerprint !== derivedFingerprint) {
    throw new Error(
      `Managed device identity fingerprint mismatch for "${deviceId}". Regenerate with scripts/deploy/seed-managed-device-identities.mjs.`
    );
  }
  return Buffer.from(privateKeyPem, 'utf8').toString('base64');
};

const findRolloutDevice = (
  registry: ManagedRegistryDevice[],
  platform: Platform,
  selector: { hostId?: string; deviceId?: string }
): ManagedRegistryDevice | null => {
  const normalizedHostId = normalizeString(selector.hostId);
  const normalizedDeviceId = normalizeString(selector.deviceId);
  return (
    registry.find(device => {
      if (device.platform !== platform || device.rolloutEnabled !== true) {
        return false;
      }
      const isHostRuntime = normalizeRuntimeTarget(device.runtimeTarget) === 'host';
      if (!isHostRuntime && !device.vmName) {
        return false;
      }
      if (normalizedDeviceId) {
        return device.deviceId === normalizedDeviceId;
      }
      return (
        resolveRolloutHostDns(device) === normalizedHostId ||
        (isHostRuntime && device.dns === normalizedHostId)
      );
    }) ?? null
  );
};

const parseArgs = (): Record<string, string> => {
  const args = process.argv.slice(3);
  const parsed: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index];
    if (!name.startsWith('--')) {
      continue;
    }
    parsed[name.slice(2)] = args[index + 1] ?? '';
    index += 1;
  }
  return parsed;
};

const command = process.argv[2] ?? '';
const args = parseArgs();
const registryPath = normalizeString(args.registry);
if (!registryPath) {
  throw new Error('--registry is required');
}

const registry = readRegistry(registryPath);

if (command === 'resolve-windows') {
  const device = findRolloutDevice(registry, 'win', {
    hostId: args['host-id'],
    deviceId: args['device-id'],
  });
  if (!device) {
    throw new Error(
      args['host-id']
        ? `Managed host not found: ${args['host-id']}`
        : `Managed device not found: ${args['device-id']}`
    );
  }
  process.stdout.write(
    JSON.stringify({
      sshHost: `${resolveHostUser(device)}@${resolveRolloutHostDns(device)}`,
      hostUser: resolveHostUser(device),
      hostId: resolveRolloutHostDns(device),
      hostName: resolveRolloutHostDns(device),
      runtimeTarget: normalizeRuntimeTarget(device.runtimeTarget),
      vmName: device.vmName,
      managedDeviceId: device.deviceId ?? '',
      managedDeviceName: device.deviceName,
      managedWorkspaceIds: normalizeWorkspaceIds(device),
      managedDevicePrivateKeyBase64: loadPrivateKeyBase64(device),
    })
  );
} else if (command === 'resolve-mac') {
  const selector = { hostId: args['host-id'], deviceId: args['device-id'] };
  const normalizedHostId = normalizeString(selector.hostId);
  const normalizedDeviceId = normalizeString(selector.deviceId);
  const selectedDevice = findRolloutDevice(registry, 'mac', selector);
  const hostRuntimeDeviceSelected =
    selectedDevice &&
    normalizeRuntimeTarget(selectedDevice.runtimeTarget) === 'host' &&
    ((normalizedDeviceId && selectedDevice.deviceId === normalizedDeviceId) ||
      (normalizedHostId &&
        (selectedDevice.dns === normalizedHostId ||
          resolveRolloutHostDns(selectedDevice) === normalizedHostId)));
  if (!selectedDevice) {
    throw new Error(
      args['host-id']
        ? `Managed host not found: ${args['host-id']}`
        : `Managed device not found: ${args['device-id']}`
    );
  }
  const guestTargets = registry
    .filter(
      device =>
        device.platform === 'mac' &&
        device.rolloutEnabled === true &&
        !hostRuntimeDeviceSelected &&
        normalizeRuntimeTarget(device.runtimeTarget) !== 'host' &&
        device.vmName &&
        resolveRolloutHostDns(device) === resolveRolloutHostDns(selectedDevice) &&
        (!normalizedDeviceId || device.deviceId === normalizedDeviceId)
    )
    .map(device => {
      const privateKeyBase64 = loadPrivateKeyBase64(device);
      const identity =
        device.deviceIdentity || privateKeyBase64
          ? {
              ...(device.deviceIdentity?.publicKey
                ? { publicKey: device.deviceIdentity.publicKey }
                : {}),
              ...(device.deviceIdentity?.publicKeyFingerprint
                ? { publicKeyFingerprint: device.deviceIdentity.publicKeyFingerprint }
                : {}),
              ...(privateKeyBase64 ? { privateKeyBase64 } : {}),
            }
          : null;
      return {
        deviceId: device.deviceId ?? '',
        deviceName: device.deviceName || device.deviceId || device.vmName,
        productionDeployment: device.productionDeployment === true,
        sourceAccess: device.sourceAccess,
        isDemoComputer: device.sourceAccess === 'demo-only' || device.tags.includes('demo'),
        ...(device.sourceAccess === 'demo-only'
          ? {
              demoIsolationScriptBase64: fs
                .readFileSync(new URL('./managed-demo-isolation.py', import.meta.url))
                .toString('base64'),
              demoModelProviderScriptBase64: fs
                .readFileSync(new URL('./managed-demo-model-provider.py', import.meta.url))
                .toString('base64'),
            }
          : {}),
        ...(normalizeString(device.rolloutHostDns) ? { dns: device.dns } : {}),
        vmName: device.vmName,
        remotePort: DEFAULT_REMOTE_PORT,
        emailTaskTriggersEnabled: device.emailTaskTriggers?.enabled === true,
        requireAnywhereAccessTwoFactor: normalizeManagedRequireTwoFactor(device),
        managedWorkspaceIds: normalizeWorkspaceIds(device),
        iosDevices: device.iosDevices ?? [],
        macosVmOptimizations: device.macosVmOptimizations ?? {},
        deviceIdentity: identity,
      };
    });
  const hostTargets = registry
    .filter(
      device =>
        device.platform === 'mac' &&
        device.rolloutEnabled === true &&
        normalizeRuntimeTarget(device.runtimeTarget) === 'host' &&
        resolveRolloutHostDns(device) === resolveRolloutHostDns(selectedDevice) &&
        ((normalizedDeviceId && device.deviceId === normalizedDeviceId) ||
          (normalizedHostId &&
            (device.dns === normalizedHostId ||
              resolveRolloutHostDns(device) === normalizedHostId)))
    )
    .map(device => {
      const privateKeyBase64 = loadPrivateKeyBase64(device);
      const identity =
        device.deviceIdentity || privateKeyBase64
          ? {
              ...(device.deviceIdentity?.publicKey
                ? { publicKey: device.deviceIdentity.publicKey }
                : {}),
              ...(device.deviceIdentity?.publicKeyFingerprint
                ? { publicKeyFingerprint: device.deviceIdentity.publicKeyFingerprint }
                : {}),
              ...(privateKeyBase64 ? { privateKeyBase64 } : {}),
            }
          : null;
      return {
        deviceId: device.deviceId ?? '',
        deviceName: device.deviceName || device.deviceId || resolveRolloutHostDns(device),
        dns: device.dns,
        runtimeTarget: 'host',
        vmName: device.vmName,
        remotePort: DEFAULT_REMOTE_PORT,
        emailTaskTriggersEnabled: device.emailTaskTriggers?.enabled === true,
        requireAnywhereAccessTwoFactor: normalizeManagedRequireTwoFactor(device),
        managedWorkspaceIds: normalizeWorkspaceIds(device),
        iosDevices: device.iosDevices ?? [],
        deviceIdentity: identity,
      };
    });
  process.stdout.write(
    JSON.stringify({
      sshHost: `${resolveHostUser(selectedDevice)}@${resolveRolloutHostDns(selectedDevice)}`,
      hostId: resolveRolloutHostDns(selectedDevice),
      hostName: resolveRolloutHostDns(selectedDevice),
      runtimeTarget: normalizeRuntimeTarget(selectedDevice.runtimeTarget),
      hostTargets,
      guestTargets,
    })
  );
} else if (command === 'resolve-linux') {
  const device = findRolloutDevice(registry, 'linux', {
    hostId: args['host-id'],
    deviceId: args['device-id'],
  });
  if (!device) {
    throw new Error(
      args['host-id']
        ? `Managed host not found: ${args['host-id']}`
        : `Managed device not found: ${args['device-id']}`
    );
  }
  process.stdout.write(
    JSON.stringify({
      sshHost: `${resolveHostUser(device)}@${resolveRolloutHostDns(device)}`,
      hostUser: resolveHostUser(device),
      hostId: resolveRolloutHostDns(device),
      hostName: resolveRolloutHostDns(device),
      vmName: device.vmName,
      managedDeviceId: device.deviceId ?? '',
      managedDeviceName: device.deviceName,
      managedWorkspaceIds: normalizeWorkspaceIds(device),
      managedDevicePrivateKeyBase64: loadPrivateKeyBase64(device),
    })
  );
} else if (command === 'resolve-ssh') {
  const device = registry.find(entry => entry.deviceId === args['device-id']);
  if (!device) {
    throw new Error(`Managed device not found: ${args['device-id']}`);
  }
  process.stdout.write(`${DEFAULT_HOST_USER}@${device.dns}`);
} else {
  throw new Error(`Unknown command: ${command}`);
}
