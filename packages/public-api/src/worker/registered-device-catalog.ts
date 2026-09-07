import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { projectRegisteredDevice } from './managed-device-registry-types';

/** Stable definitions have no employee assignment or host connection fields. */
export interface RegisteredDeviceDefinition {
  descriptor: RegisteredDeviceDescriptor;
  workspaceIds: string[];
}

/** Private runtime routing. Never serialize this structure into an inventory response. */
export type RegisteredDeviceConnection =
  | { transport: 'desktop'; hostDeviceId: string }
  | { transport: 'ios_bridge'; hostDeviceId: string; udid: string; bridgeUrl: string }
  | { transport: 'adb'; hostDeviceId: string; serial: string; host: string; port: number };

export interface RegisteredDeviceRuntime {
  deviceId: string;
  connection: RegisteredDeviceConnection;
  availability: 'online' | 'offline' | 'unknown';
}

export interface RegisteredDeviceCatalog {
  devices: RegisteredDeviceDefinition[];
  runtimeRegistrations: RegisteredDeviceRuntime[];
}

/** Routing consistency only; authentication and membership are enforced by consolidated middleware. */
export function hasRegisteredDeviceWorkspaceConflict(
  catalog: RegisteredDeviceCatalog,
  deviceId: string | null,
  workspaceIds: readonly string[]
): boolean {
  if (!deviceId || workspaceIds.length === 0) return false;
  const device = catalog.devices.find(entry => entry.descriptor.deviceId === deviceId);
  // Personal/unmanaged devices continue through the existing runtime registration boundary.
  return Boolean(device && !device.workspaceIds.some(id => workspaceIds.includes(id)));
}

const requiredString = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) {
    throw new Error(`Invalid registered device ${label}`);
  }
  return value;
};

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid registered device record');
  }
  return value as Record<string, unknown>;
};

const defaultDeviceIcon = (kind: RegisteredDeviceDescriptor['kind']): string => {
  const shape = kind === 'laptop'
    ? '<rect x="4" y="3" width="16" height="12" rx="2"/><path d="M2 19h20l-2-4H4z"/>'
    : kind === 'phone' || kind === 'tablet'
      ? '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/>'
      : kind === 'printer'
        ? '<path d="M6 9V2h12v7M6 17H3V9h18v8h-3M6 14h12v8H6z"/>'
        : '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 9h6v6H9z"/>';
  return 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="1.5" stroke-linejoin="round">' + shape + '</svg>'
  );
};

/** Validate at the private registry boundary; no connection is inferred from a display name. */
export function normalizeRegisteredDeviceCatalog(value: unknown): RegisteredDeviceCatalog {
  const source = record(value);
  if (!Array.isArray(source.devices) || !Array.isArray(source.runtimeRegistrations)) {
    throw new Error('Registered device catalog requires definitions and runtime registrations');
  }
  const identities = new Set<string>();
  const devices = source.devices.map(value => {
    const entry = record(value);
    const projected = projectRegisteredDevice(entry.descriptor);
    const descriptor = { ...projected, icon: projected.icon || defaultDeviceIcon(projected.kind) };
    if (identities.has(descriptor.deviceId)) throw new Error('Duplicate registered device identity');
    identities.add(descriptor.deviceId);
    if (!Array.isArray(entry.workspaceIds) || entry.workspaceIds.length === 0) {
      throw new Error('Registered device requires explicit workspace scope');
    }
    const workspaceIds = entry.workspaceIds.map(id => requiredString(id, 'workspace identity'));
    if (new Set(workspaceIds).size !== workspaceIds.length) throw new Error('Duplicate device workspace scope');
    return { descriptor, workspaceIds };
  });
  const runtimes = new Set<string>();
  const runtimeRegistrations = source.runtimeRegistrations.map(value => {
    const entry = record(value);
    const deviceId = requiredString(entry.deviceId, 'runtime identity');
    if (!identities.has(deviceId) || runtimes.has(deviceId)) {
      throw new Error('Unknown or duplicate registered device runtime');
    }
    runtimes.add(deviceId);
    const connection = record(entry.connection);
    const hostDeviceId = requiredString(connection.hostDeviceId, 'host identity');
    const host = devices.find(device => device.descriptor.deviceId === hostDeviceId);
    const target = devices.find(device => device.descriptor.deviceId === deviceId)!;
    if (host?.descriptor.kind !== 'laptop' ||
        !target.workspaceIds.every(id => host.workspaceIds.includes(id))) {
      throw new Error('Registered device host must be a laptop in the same workspace scope');
    }
    if (!['online', 'offline', 'unknown'].includes(String(entry.availability))) {
      throw new Error('Invalid registered device availability');
    }
    let routing: RegisteredDeviceConnection;
    if (connection.transport === 'desktop') {
      if (target.descriptor.kind !== 'laptop' || hostDeviceId !== deviceId) {
        throw new Error('Desktop registration must target its own laptop');
      }
      routing = { transport: 'desktop', hostDeviceId };
    } else if (connection.transport === 'ios_bridge') {
      if (target.descriptor.platform !== 'ios') throw new Error('iOS transport requires an iOS device');
      const bridgeUrl = requiredString(connection.bridgeUrl, 'bridge URL');
      const url = new URL(bridgeUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('Invalid registered device bridge URL');
      }
      routing = { transport: 'ios_bridge', hostDeviceId,
        udid: requiredString(connection.udid, 'native identity'), bridgeUrl };
    } else if (connection.transport === 'adb') {
      if (target.descriptor.platform !== 'android') throw new Error('ADB transport requires an Android device');
      if (!Number.isInteger(connection.port) || Number(connection.port) < 1 || Number(connection.port) > 65535) {
        throw new Error('Invalid registered ADB port');
      }
      routing = { transport: 'adb', hostDeviceId,
        serial: requiredString(connection.serial, 'native identity'),
        host: requiredString(connection.host, 'ADB host'), port: Number(connection.port) };
    } else {
      throw new Error('Unsupported registered device transport');
    }
    return { deviceId, connection: routing,
      availability: entry.availability as RegisteredDeviceRuntime['availability'] };
  });
  return { devices, runtimeRegistrations };
}
