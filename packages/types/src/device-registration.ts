import { parseDeviceControlInterface } from './device-control';
import type {
  EmployeeDeviceAssignment,
  RegisteredDeviceDescriptor,
} from './generated/runtime-api-types';

export type { EmployeeDeviceAssignment, RegisteredDeviceDescriptor };

/** Private native provisioning, never part of the renderer device inventory.
 * Shape: schema/host-phone-bridge.schema.json. Enrollment is checked separately
 * against the OS-owned guest receipt, not against caller-supplied identifiers.
 */
export interface HostPhoneBridge {
  kind: 'aglit-host-phone-bridge-v1';
  installationId: string; hostBinding: string; vmId: string; enrollmentRevision: string;
  bridgeUrl: string; token: string;
}
export function parseHostPhoneBridge(value: unknown, owner: Pick<HostPhoneBridge,
  'installationId' | 'hostBinding' | 'vmId' | 'enrollmentRevision'>): HostPhoneBridge {
  const fail = () => { throw Error('Original Host phone connection required'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const v = value as HostPhoneBridge;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (Object.keys(v).sort().join(',') !== 'bridgeUrl,enrollmentRevision,hostBinding,installationId,kind,token,vmId' ||
      v.kind !== 'aglit-host-phone-bridge-v1' || typeof v.installationId !== 'string' || !uuid.test(v.installationId) ||
      typeof v.enrollmentRevision !== 'string' || !uuid.test(v.enrollmentRevision) ||
      typeof v.hostBinding !== 'string' || !/^customer-mac:[0-9a-f]{64}$/.test(v.hostBinding) ||
      typeof v.vmId !== 'string' || !v.vmId.startsWith('aglit-') || !uuid.test(v.vmId.slice(6)) ||
      ['installationId', 'hostBinding', 'vmId', 'enrollmentRevision'].some(k => v[k as keyof HostPhoneBridge] !== owner[k as keyof typeof owner]) ||
      typeof v.token !== 'string' || v.token.length > 4096 || !/^[A-Za-z0-9._~+/-]*$/.test(v.token) ||
      typeof v.bridgeUrl !== 'string' || v.bridgeUrl.length > 128 ||
      !/^http:\/\/(?:10\.[0-9.]+|192\.168\.[0-9.]+):[0-9]{1,5}$/.test(v.bridgeUrl)) return fail();
  const url = new URL(v.bridgeUrl);
  if (url.origin !== v.bridgeUrl || !url.port || Number(url.port) < 1 || Number(url.port) > 65535) return fail();
  return { ...v };
}

/** Canonical backend presentation for an assigned employee's desktop stream. */
export function getEmployeeDesktopLabel(name: string, platform?: string): string {
  const deviceTypes: Record<string, string> = {
    mac: 'Mac',
    win: 'Windows PC',
    linux: 'Linux PC',
    ios: 'iPhone',
    android: 'Android device',
  };
  return `${name}’s ${deviceTypes[platform ?? ''] ?? 'computer'}`;
}

/** Reporting lines are code-owned authorization scope, never model supplied. */
export function validateEmployeeManagement(assignments: readonly EmployeeDeviceAssignment[]): void {
  const byId = new Map(assignments.map(assignment => [assignment.employeeId, assignment]));
  if (byId.size !== assignments.length) throw new Error('Duplicate employee identity');
  for (const employee of assignments) {
    const visited = new Set([employee.employeeId]);
    let managerId = employee.managerEmployeeId;
    while (managerId !== undefined) {
      if (!managerId || !byId.has(managerId))
        throw new Error('Manager must be an employee in the same workspace');
      if (visited.has(managerId))
        throw new Error('Employee reporting relationships must not contain cycles');
      visited.add(managerId);
      managerId = byId.get(managerId)!.managerEmployeeId;
    }
  }
}

const capabilityLabels: Record<RegisteredDeviceDescriptor['capabilities'][number], string> = {
  screen_view: 'View screen',
  pointer_input: 'Pointer and touch input',
  text_input: 'Type text',
  hardware_buttons: 'Device buttons',
  terminal: 'Terminal',
  files: 'Files',
  print: 'Print',
  scan: 'Scan',
};

/** Validate code-owned registrations before exposing or executing any assignment.
 * This is integrity validation; callers must still enforce workspace authorization.
 */
export function validateEmployeeDeviceRegistrations(
  devices: readonly RegisteredDeviceDescriptor[],
  assignments: readonly EmployeeDeviceAssignment[],
  employeeIds: readonly string[]
): void {
  validateEmployeeManagement(assignments);
  const registered = new Map<string, RegisteredDeviceDescriptor>();
  const employees = new Set(employeeIds);
  if (employees.size !== employeeIds.length) throw new Error('Duplicate employee identity');
  for (const device of devices) {
    if (!device.deviceId?.trim() || !device.displayName?.trim()) {
      throw new Error('Registered devices require an identity and display name');
    }
    if (registered.has(device.deviceId)) throw new Error(`Duplicate device: ${device.deviceId}`);
    registered.set(device.deviceId, device);
  }
  const assigned = new Set<string>();
  const primaryLaptops = new Set<string>();
  for (const assignment of assignments) {
    if (!assignment.employeeId?.trim())
      throw new Error('Employee assignment requires an agent profile');
    if (!employees.has(assignment.employeeId)) {
      throw new Error(`Device assignment references unknown employee: ${assignment.employeeId}`);
    }
    if (assigned.has(assignment.employeeId)) {
      throw new Error(`Duplicate device assignment: ${assignment.employeeId}`);
    }
    assigned.add(assignment.employeeId);
    if (assignment.primaryLaptopDeviceId !== undefined) {
      const primary = registered.get(assignment.primaryLaptopDeviceId);
      if (!primary || primary.kind !== 'laptop')
        throw new Error('An assigned primary laptop must be registered');
      if (primaryLaptops.has(primary.deviceId))
        throw new Error('Primary laptop assigned to multiple employees');
      primaryLaptops.add(primary.deviceId);
    }
    const selected = new Set(assignment.primaryLaptopDeviceId ? [assignment.primaryLaptopDeviceId] : []);
    for (const deviceId of assignment.additionalDeviceIds) {
      if (!registered.has(deviceId)) throw new Error(`Unregistered assigned device: ${deviceId}`);
      if (selected.has(deviceId)) throw new Error(`Duplicate assigned device: ${deviceId}`);
      selected.add(deviceId);
    }
  }
  for (const employeeId of employees) {
    if (!assigned.has(employeeId)) {
      throw new Error(`Employee ${employeeId} requires a device assignment`);
    }
  }
}

/** The supplied assignment must come from the caller's authorized workspace. */
export function getEmployeeRegisteredDevices(
  devices: readonly RegisteredDeviceDescriptor[],
  assignment: EmployeeDeviceAssignment
): RegisteredDeviceDescriptor[] {
  const byId = new Map(devices.map(device => [device.deviceId, device]));
  return [...(assignment.primaryLaptopDeviceId ? [assignment.primaryLaptopDeviceId] : []), ...assignment.additionalDeviceIds].map(deviceId => {
    const device = byId.get(deviceId);
    if (!device) throw new Error(`Unregistered assigned device: ${deviceId}`);
    // Copy only the generated public contract. Never spread private registry
    // records: they can contain transport endpoints or device credentials.
    return {
      deviceId: device.deviceId,
      displayName: device.displayName,
      kind: device.kind,
      capabilities: [...device.capabilities],
      ...(device.runtime ? { runtime: { ...device.runtime } } : {}),
      ...(device.controlInterface ? { controlInterface: parseDeviceControlInterface(device.controlInterface) } : {}),
      capabilityLabels: device.capabilities.map(capability => capabilityLabels[capability]),
      ...(device.platform ? { platform: device.platform } : {}),
      ...(device.icon ? { icon: device.icon } : {}),
      ...(device.availability ? { availability: device.availability } : {}),
    };
  });
}

const normalizeDeviceString = (value: unknown): string =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

/** Strip private connection/credential fields before worker or UI consumption. */
export function projectRegisteredDevice(value: unknown): RegisteredDeviceDescriptor {
  if (!value || typeof value !== 'object') throw new Error('Invalid device registration');
  const device = value as Record<string, unknown>;
  const deviceId = normalizeDeviceString(device.deviceId);
  const displayName = normalizeDeviceString(device.displayName);
  const kinds = ['laptop', 'phone', 'tablet', 'printer', 'peripheral'];
  const capabilities = [
    'screen_view',
    'pointer_input',
    'text_input',
    'hardware_buttons',
    'terminal',
    'files',
    'print',
    'scan',
  ];
  if (
    !deviceId ||
    !displayName ||
    !kinds.includes(String(device.kind)) ||
    !Array.isArray(device.capabilities) ||
    device.capabilities.some(capability => !capabilities.includes(String(capability)))
  ) {
    throw new Error(`Invalid device registration: ${deviceId || 'missing identity'}`);
  }
  if (
    device.platform !== undefined &&
    !['mac', 'win', 'linux', 'ios', 'android', 'other'].includes(String(device.platform))
  ) {
    throw new Error(`Invalid device platform: ${deviceId}`);
  }
  let runtime: RegisteredDeviceDescriptor['runtime'];
  if (device.runtime !== undefined) {
    const value = device.runtime as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        !['android_emulator', 'ios_simulator'].includes(String(value.kind)) ||
        Object.keys(value).sort().join(',') !== (value.kind === 'android_emulator'
          ? 'avdName,hostDeviceId,kind,nativeId' : 'hostDeviceId,kind,nativeId,runtimeId') ||
        !['phone', 'tablet'].includes(String(device.kind)) ||
        (value.kind === 'android_emulator' ? device.platform !== 'android' ||
          typeof value.nativeId !== 'string' || !/^emulator-[0-9]+$/.test(value.nativeId) ||
          typeof value.avdName !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(value.avdName)
          : device.platform !== 'ios' || typeof value.nativeId !== 'string' ||
          !/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/i.test(value.nativeId) ||
          typeof value.runtimeId !== 'string' || !/^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9-]+$/.test(value.runtimeId)) ||
        !normalizeDeviceString(value.hostDeviceId) || value.hostDeviceId !== normalizeDeviceString(value.hostDeviceId))
      throw new Error(`Invalid virtual device runtime: ${deviceId}`);
    runtime = { kind: value.kind as 'android_emulator' | 'ios_simulator', nativeId: value.nativeId as string,
      hostDeviceId: value.hostDeviceId as string,
      ...(value.kind === 'android_emulator' ? { avdName: value.avdName as string } : { runtimeId: value.runtimeId as string }) };
  }
  return {
    deviceId,
    displayName,
    kind: device.kind as RegisteredDeviceDescriptor['kind'],
    ...(runtime ? { runtime } : {}),
    ...(device.controlInterface !== undefined ? { controlInterface: parseDeviceControlInterface(device.controlInterface) } : {}),
    capabilities: [...new Set(device.capabilities)] as RegisteredDeviceDescriptor['capabilities'],
    capabilityLabels: [
      ...new Set(device.capabilities as RegisteredDeviceDescriptor['capabilities']),
    ].map(capability => capabilityLabels[capability]),
    ...(device.platform
      ? { platform: device.platform as RegisteredDeviceDescriptor['platform'] }
      : {}),
    ...(normalizeDeviceString(device.icon) ? { icon: normalizeDeviceString(device.icon) } : {}),
  };
}

/** Stable definitions have no employee assignment or host connection fields. */
export interface RegisteredDeviceDefinition {
  descriptor: RegisteredDeviceDescriptor;
  /** A device belongs to one shared team workspace; the array preserves the registry wire format. */
  workspaceIds: string[];
}

/** Private runtime routing. Never serialize this structure into an inventory response. */
export type RegisteredDeviceConnection =
  | { transport: 'desktop'; hostDeviceId: string }
  | { transport: 'app'; hostDeviceId: string; appId: string; windowId?: string }
  | { transport: 'ios_bridge'; hostDeviceId: string; udid: string; bridgeUrl: string; simulatorRuntimeId?: string }
  | { transport: 'adb'; hostDeviceId: string; serial: string; host: string; port: number; avdName?: string };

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
  const shape =
    kind === 'laptop'
      ? '<rect x="4" y="3" width="16" height="12" rx="2"/><path d="M2 19h20l-2-4H4z"/>'
      : kind === 'phone' || kind === 'tablet'
        ? '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/>'
        : kind === 'printer'
          ? '<path d="M6 9V2h12v7M6 17H3V9h18v8h-3M6 14h12v8H6z"/>'
          : '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 9h6v6H9z"/>';
  return (
    'data:image/svg+xml,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="1.5" stroke-linejoin="round">' +
        shape +
        '</svg>'
    )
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
    if (identities.has(descriptor.deviceId))
      throw new Error('Duplicate registered device identity');
    identities.add(descriptor.deviceId);
    if (!Array.isArray(entry.workspaceIds) || entry.workspaceIds.length !== 1) {
      throw new Error('Registered device requires exactly one workspace');
    }
    const workspaceIds = entry.workspaceIds.map(id => requiredString(id, 'workspace identity'));
    if (new Set(workspaceIds).size !== workspaceIds.length)
      throw new Error('Duplicate device workspace scope');
    return { descriptor, workspaceIds };
  });
  const runtimes = new Set<string>();
  const nativeIdentities = new Set<string>();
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
    if (
      host?.descriptor.kind !== 'laptop' ||
      !target.workspaceIds.every(id => host.workspaceIds.includes(id))
    ) {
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
    } else if (connection.transport === 'app') {
      const appId = requiredString(connection.appId, 'control app identity');
      if (!['printer', 'peripheral'].includes(target.descriptor.kind) ||
          target.descriptor.platform !== 'other' || appId.length > 1024 || /[\x00-\x1f]/.test(appId))
        throw Error('App control requires an explicit peripheral and native app identity');
      const windowId = connection.windowId === undefined ? undefined : requiredString(connection.windowId, 'control window');
      if (windowId !== undefined && !/^[1-9][0-9]{0,15}$/.test(windowId)) throw Error('Invalid registered control window');
      routing = { transport: 'app', hostDeviceId, appId, ...(windowId ? {windowId} : {}) };
    } else if (connection.transport === 'ios_bridge') {
      if (target.descriptor.platform !== 'ios')
        throw new Error('iOS transport requires an iOS device');
      const bridgeUrl = requiredString(connection.bridgeUrl, 'bridge URL');
      const url = new URL(bridgeUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('Invalid registered device bridge URL');
      }
      routing = {
        transport: 'ios_bridge',
        hostDeviceId,
        udid: requiredString(connection.udid, 'native identity'),
        bridgeUrl,
        ...(target.descriptor.runtime?.kind === 'ios_simulator'
          ? { simulatorRuntimeId: requiredString(connection.simulatorRuntimeId, 'simulator runtime') } : {}),
      };
    } else if (connection.transport === 'adb') {
      if (target.descriptor.platform !== 'android')
        throw new Error('ADB transport requires an Android device');
      if (
        !Number.isInteger(connection.port) ||
        Number(connection.port) < 1 ||
        Number(connection.port) > 65535
      ) {
        throw new Error('Invalid registered ADB port');
      }
      routing = {
        transport: 'adb',
        hostDeviceId,
        serial: requiredString(connection.serial, 'native identity'),
        host: requiredString(connection.host, 'ADB host'),
        port: Number(connection.port),
        ...(target.descriptor.runtime ? { avdName: requiredString(connection.avdName, 'AVD identity') } : {}),
      };
    } else {
      throw new Error('Unsupported registered device transport');
    }
    const virtual = target.descriptor.runtime;
    if (virtual && (virtual.hostDeviceId !== hostDeviceId || (virtual.kind === 'android_emulator'
      ? routing.transport !== 'adb' || virtual.nativeId !== routing.serial || virtual.avdName !== routing.avdName
      : routing.transport !== 'ios_bridge' || virtual.nativeId !== routing.udid || virtual.runtimeId !== routing.simulatorRuntimeId)))
      throw new Error('Virtual device runtime must match its original host routing');
    if (routing.transport === 'ios_bridge' && /^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/i.test(routing.udid) && !virtual)
      throw new Error('iOS simulator registration requires explicit runtime identity');
    if (routing.transport === 'adb' && /^emulator-/.test(routing.serial) && !target.descriptor.runtime)
      throw new Error('Android emulator registration requires explicit runtime identity');
    if (routing.transport !== 'desktop') {
      const nativeId = routing.transport === 'ios_bridge' ? routing.udid.toLowerCase().replace(/-/g, '') : routing.transport === 'app' ? 'app:' + JSON.stringify([routing.appId,routing.windowId ?? null]) : routing.serial;
      const identity = JSON.stringify([hostDeviceId, nativeId]);
      if (nativeIdentities.has(identity)) throw Error('Duplicate native device registration on original host');
      nativeIdentities.add(identity);
    }
    return {
      deviceId,
      connection: routing,
      availability: entry.availability as RegisteredDeviceRuntime['availability'],
    };
  });
  return { devices, runtimeRegistrations };
}

/** Presence and volatile health samples must not rewrite registration indexes. */
export function remoteDeviceRegistrationSignature(device: {
  deviceId: string;
  deviceName: string;
  platform?: string;
  appVersion?: string;
  specs?: object;
  enabled?: boolean;
  agentEmailBoxes?: readonly object[];
  managedWorkspaces?: readonly object[];
  attachedDevices?: readonly DeviceDirectoryEntry[];
}): string {
  const stableSpecs = Object.entries(device.specs ?? {})
    .filter(([key]) => key !== 'battery' && key !== 'storageFreeGb')
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([device.deviceId, device.deviceName, device.platform, device.appVersion,
    device.enabled ?? true, stableSpecs, device.agentEmailBoxes ?? [], device.managedWorkspaces ?? [], device.attachedDevices ?? null]);
}


/** Directory labels only: native routing, capabilities and credentials stay private. */
export type DeviceDirectoryEntry = { deviceId: string; displayName: string; platform: string };
export function isDeviceDirectoryInventory(value: unknown): value is DeviceDirectoryEntry[] {
  if (!Array.isArray(value) || value.length > 160) return false;
  const ids = new Set<string>();
  return value.every(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        Object.keys(entry).sort().join(',') !== 'deviceId,displayName,platform' ||
        typeof entry.deviceId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(entry.deviceId) ||
        ids.has(entry.deviceId) || typeof entry.displayName !== 'string' ||
        !entry.displayName.trim() || entry.displayName.length > 256 ||
        /[\u0000-\u001f]/.test(entry.displayName) ||
        !['mac','win','linux','ios','android','other'].includes(entry.platform)) return false;
    ids.add(entry.deviceId);
    return true;
  });
}
