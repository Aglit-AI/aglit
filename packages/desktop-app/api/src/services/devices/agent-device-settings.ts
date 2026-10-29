import {
  normalizeRegisteredDeviceCatalog, projectRegisteredDevice,
  validateEmployeeDeviceRegistrations,
  type EmployeeDeviceAssignment, type RegisteredDeviceCatalog,
  type RegisteredDeviceDescriptor, type RegisteredDeviceConnection,
} from '@aglit-ai/types/device-registration';
import type { RuntimeApi } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { managedRuntimeCatalog } from '../core/managed-runtime-data';
import { readAgentPhoneAccess, writeAgentPhoneAccess, assertAgentPhoneAccess } from './agent-phone-access';
import { discoverAgentPhones } from './agent-phone-discovery';
import { resolveEmployeeDeviceInventory, type RegisteredDeviceScope } from './registered-device-service';

const namespace = 'employee-phone-attachments';
const catalog = managedRuntimeCatalog as unknown as RegisteredDeviceCatalog;
export type Attachment = {
  employeeId: string; agentId: string; primaryLaptopDeviceId: string;
  device: RegisteredDeviceDescriptor;
  connection: Exclude<RegisteredDeviceConnection, { transport: 'desktop' }>;
};
type Stored = { version: 1; phones: Attachment[] };
export type DeviceSettingsScope = RegisteredDeviceScope & { assertCurrent(): Promise<void> };
export class DeviceSettingsError extends Error {
  constructor(message: string, readonly status: 400 | 409 | 503) { super(message); }
}
let mutation: Promise<unknown> = Promise.resolve();

async function read(storage: FileStorageManager, workspaceId: string): Promise<Attachment[]> {
  const stored = await storage.get<Stored>(namespace, workspaceId);
  if (!stored) return [];
  if (stored.version !== 1 || !Array.isArray(stored.phones) || stored.phones.length > 16)
    throw Error('Phone registrations are unavailable');
  return stored.phones;
}

async function filterPhoneAccess(storage: FileStorageManager, workspaceId: string,
  assignments: readonly EmployeeDeviceAssignment[], registry: RegisteredDeviceCatalog) {
  const phoneIds = new Set(registry.devices.filter(entry =>
    ['ios', 'android'].includes(entry.descriptor.platform ?? '')).map(entry => entry.descriptor.deviceId));
  return Promise.all(assignments.map(async employee => {
    const enabled = !employee.additionalDeviceIds.some(id => phoneIds.has(id)) ||
      await readAgentPhoneAccess(storage, { workspaceId, agentId: employee.agentId,
        primaryLaptopDeviceId: employee.primaryLaptopDeviceId });
    return { ...employee, additionalDeviceIds: employee.additionalDeviceIds.filter(id => enabled || !phoneIds.has(id)) };
  }));
}

/** Called on every authoritative assignment read, including input dispatch and lease checks.
 * Stored additions can extend an employee's peripherals, never replace its laptop or roster.
 */
export async function extendAttachedDeviceAssignments(storage: FileStorageManager, workspaceId: string,
  assignments: readonly EmployeeDeviceAssignment[], registry: RegisteredDeviceCatalog = catalog): Promise<EmployeeDeviceAssignment[]> {
  workspaceId = workspaceId.replace(/^aglref_/i, '');
  const phones = await read(storage, workspaceId);
  if (!phones.length) return filterPhoneAccess(storage, workspaceId, assignments, registry);
  const current = normalizeRegisteredDeviceCatalog(registry);
  const merged = assignments.map(entry => ({ ...entry, additionalDeviceIds: [...entry.additionalDeviceIds] }));
  for (const phone of phones) {
    const employee = merged.find(entry => entry.employeeId === phone.employeeId && entry.agentId === phone.agentId &&
      entry.primaryLaptopDeviceId === phone.primaryLaptopDeviceId);
    if (!employee || !['ios_bridge', 'adb'].includes(phone.connection?.transport) ||
        phone.connection.hostDeviceId !== employee.primaryLaptopDeviceId ||
        phone.device?.platform !== (phone.connection.transport === 'ios_bridge' ? 'ios' : 'android') ||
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
  return filterPhoneAccess(storage, workspaceId, merged, validated);
}

export async function getAgentDeviceSettings(storage: FileStorageManager, scope: DeviceSettingsScope,
  assignments: readonly EmployeeDeviceAssignment[], registry: RegisteredDeviceCatalog = catalog): Promise<RuntimeApi.AgentDeviceSettings> {
  await scope.assertCurrent();
  const revision = await readAgentPhoneAccess(storage, scope);
  const discovery = revision ? await discoverAgentPhones(scope, registry) : { phones: [], connections: [] };
  await scope.assertCurrent();
  if (revision !== await readAgentPhoneAccess(storage, scope)) throw Error('Phone access changed. Refresh settings.');
  const connected = discovery.phones;
  const inventory = resolveEmployeeDeviceInventory(registry, assignments, scope);
  const online = new Set(connected.map(entry => entry.device.deviceId));
  return {
    enabled: Boolean(revision),
    connections: discovery.connections,
    devices: inventory.devices.map(device => ['ios', 'android'].includes(device.platform ?? '')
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
    await scope.assertCurrent();
    await assertAgentPhoneAccess(storage, scope);
    const assignments = await loadAssignments();
    const inventory = resolveEmployeeDeviceInventory(registry, assignments, scope);
    const phone = (await discoverAgentPhones(scope, registry)).phones.find(entry => entry.device.deviceId === deviceId);
    if (!phone) throw new DeviceSettingsError('Reconnect this phone to the employee’s original host.', 409);
    if (assignments.some(entry => entry.employeeId !== inventory.assignment.employeeId && entry.additionalDeviceIds.includes(deviceId)))
      throw new DeviceSettingsError('This phone is already assigned to another employee.', 409);
    if (!inventory.assignment.additionalDeviceIds.includes(deviceId)) {
      const phones = await read(storage, scope.workspaceId);
      if (phones.some(entry => entry.device.deviceId === deviceId && entry.employeeId !== inventory.assignment.employeeId))
        throw new DeviceSettingsError('This phone is already assigned to another employee.', 409);
      if (phones.length >= 16) throw new DeviceSettingsError('This workspace has reached its phone attachment limit.', 409);
      await scope.assertCurrent();
      await assertAgentPhoneAccess(storage, scope);
      await storage.put<Stored>(namespace, scope.workspaceId, { version: 1,
        phones: [...phones, { ...phone, employeeId: inventory.assignment.employeeId }] });
    }
    const updated = await loadAssignments();
    return getAgentDeviceSettings(storage, scope, updated, registry);
  });
  mutation = operation;
  return operation;
}

/** Serialized with attachments so disable cannot race a new assignment into an old lease. */
export function setAgentPhoneAccess(storage: FileStorageManager, scope: DeviceSettingsScope,
  loadAssignments: () => Promise<EmployeeDeviceAssignment[]>, input: unknown, registry: RegisteredDeviceCatalog = catalog) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join(',') !== 'enabled' ||
      typeof (input as { enabled?: unknown }).enabled !== 'boolean') throw new DeviceSettingsError('Invalid phone access input', 400);
  const enabled = (input as { enabled: boolean }).enabled;
  const operation = mutation.catch(() => {}).then(async () => {
    await scope.assertCurrent();
    // Retain the revision for an idempotent refresh; a real toggle revokes old viewers.
    if (Boolean(await readAgentPhoneAccess(storage, scope)) !== enabled)
      await writeAgentPhoneAccess(storage, scope, enabled);
    const assignments = await loadAssignments();
    return getAgentDeviceSettings(storage, scope, assignments, registry);
  });
  mutation = operation;
  return operation;
}
