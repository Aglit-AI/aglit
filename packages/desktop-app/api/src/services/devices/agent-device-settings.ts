import { createHash } from 'node:crypto';
import {
  normalizeRegisteredDeviceCatalog, projectRegisteredDevice,
  validateEmployeeDeviceRegistrations,
  type EmployeeDeviceAssignment, type RegisteredDeviceCatalog,
  type RegisteredDeviceDescriptor, type RegisteredDeviceConnection,
} from '@aglit-ai/types/device-registration';
import type { FileStorageManager } from '../core/file-storage-manager';
import { managedRuntimeCatalog } from '../core/managed-runtime-data';
import { rewriteTartGuestBridgeUrl } from '../tool/first-party-providers/common/tart-guest-gateway';
import { resolveEmployeeDeviceInventory, type RegisteredDeviceScope } from './registered-device-service';

const namespace = 'employee-phone-attachments';
const catalog = managedRuntimeCatalog as unknown as RegisteredDeviceCatalog;
type Attachment = {
  employeeId: string; agentId: string; primaryLaptopDeviceId: string;
  device: RegisteredDeviceDescriptor;
  connection: Extract<RegisteredDeviceConnection, { transport: 'ios_bridge' }>;
};
type Stored = { version: 1; phones: Attachment[] };
export type DeviceSettingsScope = RegisteredDeviceScope & { assertCurrent(): Promise<void> };
export class DeviceSettingsError extends Error {
  constructor(message: string, readonly status: 400 | 409 | 503) { super(message); }
}
const canonicalUdid = (id: string) => id.replace(/-/g, '').toLowerCase();
let mutation: Promise<unknown> = Promise.resolve();

async function read(storage: FileStorageManager, workspaceId: string): Promise<Attachment[]> {
  const stored = await storage.get<Stored>(namespace, workspaceId);
  if (!stored) return [];
  if (stored.version !== 1 || !Array.isArray(stored.phones) || stored.phones.length > 16)
    throw Error('Phone registrations are unavailable');
  return stored.phones;
}

/** Called on every authoritative assignment read, including input dispatch and lease checks.
 * Stored additions can extend an employee's peripherals, never replace its laptop or roster.
 */
export async function extendAttachedDeviceAssignments(storage: FileStorageManager, workspaceId: string,
  assignments: readonly EmployeeDeviceAssignment[], registry: RegisteredDeviceCatalog = catalog): Promise<EmployeeDeviceAssignment[]> {
  workspaceId = workspaceId.replace(/^aglref_/i, '');
  const phones = await read(storage, workspaceId);
  if (!phones.length) return assignments.map(entry => ({ ...entry, additionalDeviceIds: [...entry.additionalDeviceIds] }));
  const current = normalizeRegisteredDeviceCatalog(registry);
  const merged = assignments.map(entry => ({ ...entry, additionalDeviceIds: [...entry.additionalDeviceIds] }));
  for (const phone of phones) {
    const employee = merged.find(entry => entry.employeeId === phone.employeeId && entry.agentId === phone.agentId &&
      entry.primaryLaptopDeviceId === phone.primaryLaptopDeviceId);
    if (!employee || phone.connection?.transport !== 'ios_bridge' ||
        phone.connection.hostDeviceId !== employee.primaryLaptopDeviceId || phone.device?.platform !== 'ios' ||
        phone.device.kind !== 'phone') throw Error('Stored phone assignment no longer matches its employee');
    const definition = { descriptor: projectRegisteredDevice(phone.device), workspaceIds: [workspaceId] };
    const runtime = { deviceId: definition.descriptor.deviceId, connection: phone.connection, availability: 'unknown' as const };
    const existing = current.devices.find(entry => entry.descriptor.deviceId === runtime.deviceId);
    const existingRuntime = current.runtimeRegistrations.find(entry => entry.deviceId === runtime.deviceId);
    if (existing && (existing.workspaceIds[0] !== workspaceId || !existingRuntime ||
        JSON.stringify(existingRuntime.connection) !== JSON.stringify(runtime.connection)))
      throw Error('Phone registration conflicts with its original host');
    if (!existing) { current.devices.push(definition); current.runtimeRegistrations.push(runtime); }
    if (!employee.additionalDeviceIds.includes(runtime.deviceId)) employee.additionalDeviceIds.push(runtime.deviceId);
  }
  // Validate before publishing native routing, including on a corrupt persisted record.
  const validated = normalizeRegisteredDeviceCatalog(current);
  validateEmployeeDeviceRegistrations(validated.devices.filter(entry => entry.workspaceIds.includes(workspaceId))
    .map(entry => entry.descriptor), merged, merged.map(entry => entry.employeeId));
  for (const entry of validated.devices) if (!registry.devices.some(old => old.descriptor.deviceId === entry.descriptor.deviceId))
    registry.devices.push(entry);
  for (const entry of validated.runtimeRegistrations) if (!registry.runtimeRegistrations.some(old => old.deviceId === entry.deviceId))
    registry.runtimeRegistrations.push(entry);
  return merged;
}

async function discover(scope: DeviceSettingsScope, registry: RegisteredDeviceCatalog = catalog): Promise<Attachment[]> {
  await scope.assertCurrent();
  const registered = normalizeRegisteredDeviceCatalog(registry);
  const bridges = [...new Set(registered.runtimeRegistrations.flatMap(entry =>
    entry.connection.transport === 'ios_bridge' && entry.connection.hostDeviceId === scope.primaryLaptopDeviceId
      ? [entry.connection.bridgeUrl.replace(/\/$/, '')] : []))];
  // The bridge is operator-provisioned on this exact host. A renderer cannot choose a URL.
  const configured = process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL;
  const origin = configured || (bridges.length === 1 ? bridges[0] : undefined);
  if (!origin) throw Error('Connect the iPhone bridge on this employee’s original host first.');
  const url = new URL(rewriteTartGuestBridgeUrl(origin));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw Error('Invalid configured phone bridge');
  const response = await fetch(new URL('/devices', url), { redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN ? { authorization: `Bearer ${process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN}` } : {} });
  if (!response.ok) throw Error('The original phone bridge is unavailable.');
  const payload = await response.json();
  if (payload.ok !== true || !Array.isArray(payload.devices) || payload.devices.length > 16)
    throw Error('Invalid connected phone inventory');
  await scope.assertCurrent();
  const seen = new Set<string>();
  return payload.devices.flatMap((phone: {udid?: unknown; name?: unknown; trustedHostAttached?: unknown}) => {
    if (typeof phone.udid !== 'string' || !/^(?:[a-fA-F0-9]{8}-?[a-fA-F0-9]{16}|[a-fA-F0-9]{40})$/.test(phone.udid) ||
        ![true, 'true'].includes(phone.trustedHostAttached as boolean | string)) return [];
    const udid = canonicalUdid(phone.udid);
    if (seen.has(udid)) throw Error('Ambiguous connected phone inventory');
    seen.add(udid);
    const existing = registered.runtimeRegistrations.filter(entry => entry.connection.transport === 'ios_bridge' &&
      canonicalUdid(entry.connection.udid) === udid);
    // Never adopt a phone already registered to a different physical host or workspace.
    if (existing.length > 1 || existing.some(entry => entry.connection.hostDeviceId !== scope.primaryLaptopDeviceId ||
        registered.devices.find(device => device.descriptor.deviceId === entry.deviceId)?.workspaceIds[0] !== scope.workspaceId)) return [];
    const deviceId = existing[0]?.deviceId || 'device-ios-' + createHash('sha256')
      .update(scope.primaryLaptopDeviceId + ':' + udid).digest('hex').slice(0, 24);
    const device = registered.devices.find(entry => entry.descriptor.deviceId === deviceId)?.descriptor || projectRegisteredDevice({
      deviceId, displayName: typeof phone.name === 'string' ? phone.name.slice(0, 100).trim() || 'iPhone' : 'iPhone',
      kind: 'phone', platform: 'ios', capabilities: ['screen_view', 'pointer_input', 'text_input', 'hardware_buttons'],
    });
    return [{ employeeId: '', agentId: scope.agentId, primaryLaptopDeviceId: scope.primaryLaptopDeviceId, device,
      connection: existing[0]?.connection as Attachment['connection'] ||
        { transport: 'ios_bridge' as const, hostDeviceId: scope.primaryLaptopDeviceId, udid: phone.udid, bridgeUrl: url.origin } }];
  });
}

export async function getAgentDeviceSettings(storage: FileStorageManager, scope: DeviceSettingsScope,
  assignments: readonly EmployeeDeviceAssignment[], registry: RegisteredDeviceCatalog = catalog) {
  const connected = await discover(scope, registry);
  const inventory = resolveEmployeeDeviceInventory(registry, assignments, scope);
  const online = new Set(connected.map(entry => entry.device.deviceId));
  return {
    devices: inventory.devices.map(device => device.platform === 'ios'
      ? { ...device, availability: online.has(device.deviceId) ? 'online' as const : 'offline' as const } : device),
    available: connected.filter(phone => !assignments.some(entry => entry.additionalDeviceIds.includes(phone.device.deviceId)))
      .map(phone => ({ ...projectRegisteredDevice(phone.device), availability: 'online' as const })),
  };
}

export function attachAgentDevice(storage: FileStorageManager, scope: DeviceSettingsScope,
  loadAssignments: () => Promise<EmployeeDeviceAssignment[]>, input: unknown, registry: RegisteredDeviceCatalog = catalog) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join(',') !== 'device_id' ||
      typeof (input as {device_id?: unknown}).device_id !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test((input as {device_id: string}).device_id)) throw new DeviceSettingsError('Invalid device attachment input', 400);
  const deviceId = (input as {device_id: string}).device_id;
  const operation = mutation.catch(() => {}).then(async () => {
    const assignments = await loadAssignments();
    const inventory = resolveEmployeeDeviceInventory(registry, assignments, scope);
    const phone = (await discover(scope, registry)).find(entry => entry.device.deviceId === deviceId);
    if (!phone) throw new DeviceSettingsError('Reconnect this iPhone to the employee’s original host.', 409);
    if (assignments.some(entry => entry.employeeId !== inventory.assignment.employeeId && entry.additionalDeviceIds.includes(deviceId)))
      throw new DeviceSettingsError('This phone is already assigned to another employee.', 409);
    if (!inventory.assignment.additionalDeviceIds.includes(deviceId)) {
      const phones = await read(storage, scope.workspaceId);
      if (phones.length >= 16) throw new DeviceSettingsError('This workspace has reached its phone attachment limit.', 409);
      await scope.assertCurrent();
      await storage.put<Stored>(namespace, scope.workspaceId, { version: 1,
        phones: [...phones, { ...phone, employeeId: inventory.assignment.employeeId }] });
    }
    const updated = await loadAssignments();
    return getAgentDeviceSettings(storage, scope, updated, registry);
  });
  mutation = operation;
  return operation;
}
