import { isDeepStrictEqual } from 'node:util';
import { canReplaceDeviceAttachment } from './device-attachment-ownership';
import {
  normalizeRegisteredDeviceCatalog, projectRegisteredDevice,
  validateEmployeeDeviceRegistrations,
  type EmployeeDeviceAssignment, type RegisteredDeviceCatalog,
  type RegisteredDeviceDescriptor, type RegisteredDeviceConnection,
} from '@aglit-ai/types/device-registration';
import type { RuntimeApi } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { prepareAppDevice } from './app-device-surfaces';
import { discoverAgentPhones } from './agent-phone-discovery';
import { resolveEmployeeDeviceInventory, type RegisteredDeviceScope } from './registered-device-service';

const namespace = 'employee-phone-attachments';
export type Attachment = {
   employeeId: string; primaryLaptopDeviceId: string;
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
  if (stored.version !== 1 || !Array.isArray(stored.phones) || stored.phones.length > 160)
    throw Error('Phone registrations are unavailable');
  return stored.phones;
}

/** Preserve exact existing peripheral ownership when retiring package partitions.
 * This copies only this employee's attachments on this original host. A package
 * roster cannot grant devices, translate employee IDs, or replace a native route.
 * Keep the original records intact for recovery; the current partition owns new edits. */
export async function migrateOwnedDeviceAttachments(storage: FileStorageManager, scope: DeviceSettingsScope, registry: RegisteredDeviceCatalog) {
  const migrations = 'employee-device-attachment-migrations';
  const operation = mutation.catch(() => {}).then(async () => {
    await scope.assertCurrent();
    if (await storage.get(migrations, scope.workspaceId)) return;
    const keys = await storage.list(namespace);
    if (keys.length > 256) throw Error('Peripheral ownership migration requires a bounded attachment store');
    const current = await read(storage, scope.workspaceId);
    const merged = [...current];
    for (const key of keys) {
      if (key === scope.workspaceId) continue;
      const previous = await storage.get<Stored>(namespace, key);
      if (!previous || previous.version !== 1 || !Array.isArray(previous.phones) || previous.phones.length > 160) continue;
      for (const attachment of previous.phones) {
        if (!attachment || typeof attachment !== 'object') continue;
        if (attachment.employeeId !== scope.employeeId ||
            attachment.primaryLaptopDeviceId !== scope.primaryLaptopDeviceId) continue;
        if (attachment.connection?.hostDeviceId !== scope.primaryLaptopDeviceId ||
            !['ios_bridge', 'adb', 'app'].includes(attachment.connection.transport))
          throw Error('Original peripheral route required for ownership migration');
        const existing = merged.find(entry => entry.device.deviceId === attachment.device.deviceId);
        if (existing && !isDeepStrictEqual(existing, attachment))
          throw Error('Conflicting original peripheral ownership');
        if (!existing) merged.push(attachment);
      }
    }
    if (merged.length > 160) throw Error('Peripheral attachment limit exceeded during ownership migration');
    normalizeRegisteredDeviceCatalog({
      // Peripherals are validated with their already admitted original host.
      // An attachment-only catalogue has no laptop and rejects every saved route.
      devices: [...registry.devices, ...merged.map(entry => ({ descriptor: entry.device, workspaceIds: [scope.workspaceId] }))],
      runtimeRegistrations: [...registry.runtimeRegistrations, ...merged.map(entry => ({ deviceId: entry.device.deviceId,
        connection: entry.connection, availability: 'unknown' as const }))],
    });
    await scope.assertCurrent();
    if (merged.length !== current.length)
      await storage.put<Stored>(namespace, scope.workspaceId, { version: 1, phones: merged });
    await storage.put(migrations, scope.workspaceId, { version: 1,
      employeeId: scope.employeeId, primaryLaptopDeviceId: scope.primaryLaptopDeviceId });
  });
  mutation = operation;
  await operation;
}

/** Called on every authoritative assignment read, including input dispatch and lease checks.
 * Stored additions can extend an employee's peripherals, never replace its laptop or roster.
 */
export async function extendAttachedDeviceAssignments(storage: FileStorageManager, workspaceId: string,
  assignments: readonly EmployeeDeviceAssignment[], registry: RegisteredDeviceCatalog): Promise<EmployeeDeviceAssignment[]> {
  workspaceId = workspaceId.replace(/^aglref_/i, '');
  const phones = await read(storage, workspaceId);
  if (!phones.length) return assignments.map(entry => ({ ...entry, additionalDeviceIds: [...entry.additionalDeviceIds] }));
  const current = normalizeRegisteredDeviceCatalog(registry);
  const merged = assignments.map(entry => ({ ...entry, additionalDeviceIds: [...entry.additionalDeviceIds] }));
  for (const phone of phones) {
    const employee = merged.find(entry => entry.employeeId === phone.employeeId &&
      (entry.primaryLaptopDeviceId === undefined || entry.primaryLaptopDeviceId === phone.primaryLaptopDeviceId));
    // Retained attachments for a previous employee do not belong to this roster.
    // Preserve their records without granting the current employee their devices.
    if (!employee) continue;
    if (!['ios_bridge', 'adb', 'app'].includes(phone.connection?.transport) ||
        phone.connection.hostDeviceId !== phone.primaryLaptopDeviceId ||
        (phone.connection.transport === 'app'
          ? phone.device?.platform !== 'other' || !['printer', 'peripheral'].includes(phone.device.kind)
          : phone.device?.platform !== (phone.connection.transport === 'ios_bridge' ? 'ios' : 'android') ||
            !['phone', 'tablet'].includes(phone.device.kind))) throw Error('Stored peripheral assignment no longer matches its employee');
    const definition = { descriptor: projectRegisteredDevice(phone.device), workspaceIds: [workspaceId] };
    const runtime = { deviceId: definition.descriptor.deviceId, connection: phone.connection, availability: 'unknown' as const };
    const existing = current.devices.find(entry => entry.descriptor.deviceId === runtime.deviceId);
    const existingRuntime = current.runtimeRegistrations.find(entry => entry.deviceId === runtime.deviceId);
    if (existing && (existing.workspaceIds[0] !== workspaceId || !existingRuntime ||
        !isDeepStrictEqual(existingRuntime.connection, runtime.connection)))
      throw Error('Phone registration conflicts with its original host');
    if (!existing) { current.devices.push(definition); current.runtimeRegistrations.push(runtime); }
    else current.devices[current.devices.indexOf(existing)] = definition;
    if (!employee.additionalDeviceIds.includes(runtime.deviceId)) employee.additionalDeviceIds.push(runtime.deviceId);
  }
  // Validate before publishing native routing, including on a corrupt persisted record.
  const validated = normalizeRegisteredDeviceCatalog(current);
  validateEmployeeDeviceRegistrations(validated.devices.filter(entry => entry.workspaceIds.includes(workspaceId))
    .map(entry => entry.descriptor), merged, merged.map(entry => entry.employeeId));
  for (const entry of validated.devices) {
    const existing = registry.devices.find(old => old.descriptor.deviceId === entry.descriptor.deviceId);
    if (!existing) registry.devices.push(entry);
    else if (phones.some(phone => phone.device.deviceId === entry.descriptor.deviceId)) existing.descriptor = entry.descriptor;
  }
  for (const entry of validated.runtimeRegistrations) if (!registry.runtimeRegistrations.some(old => old.deviceId === entry.deviceId))
    registry.runtimeRegistrations.push(entry);
  return merged;
}

/** Read saved assignments without probing USB devices, booting simulators or controlling a window. */
export function getAgentAssignedDevices(scope: RegisteredDeviceScope,
  assignments: readonly EmployeeDeviceAssignment[], registry: RegisteredDeviceCatalog) {
  return resolveEmployeeDeviceInventory(registry, assignments, scope).devices;
}

/** Retain an existing app route; this neither opens its window nor grants input. */
function retainedAppDevice(entry: Attachment | undefined, scope: DeviceSettingsScope): Attachment | undefined {
  if (entry?.connection?.transport !== 'app' ||
      entry.primaryLaptopDeviceId !== scope.primaryLaptopDeviceId ||
      entry.connection.hostDeviceId !== scope.primaryLaptopDeviceId ||
      entry.device?.platform !== 'other' || !['printer', 'peripheral'].includes(entry.device.kind) ||
      typeof entry.connection.appId !== 'string' || !entry.connection.appId.length ||
      entry.connection.appId.length > 1024 || [...entry.connection.appId].some(character => character.charCodeAt(0) < 32) ||
      typeof entry.connection.windowId !== 'string' || !/^[1-9][0-9]{0,15}$/.test(entry.connection.windowId))
    return undefined;
  return { ...entry, device: projectRegisteredDevice(entry.device) };
}

export async function getAgentDeviceSettings(storage: FileStorageManager, scope: DeviceSettingsScope,
  assignments: readonly EmployeeDeviceAssignment[], registry: RegisteredDeviceCatalog): Promise<RuntimeApi.AgentDeviceSettings> {
  await scope.assertCurrent();
  const discovery = await discoverAgentPhones(scope, registry);
  const retained = await read(storage, scope.workspaceId);
  await scope.assertCurrent();
  const connected = discovery.phones;
  const inventory = resolveEmployeeDeviceInventory(registry, assignments, scope);
  const available = new Map(connected
    .filter(entry => !assignments.some(owner => owner.additionalDeviceIds.includes(entry.device.deviceId)))
    .map(entry => [entry.device.deviceId, {
      ...projectRegisteredDevice(entry.device), availability: entry.device.availability ?? 'online' as const,
    }]));
  for (const entry of retained) {
    const app = retainedAppDevice(entry, scope);
    if (!app || available.has(app.device.deviceId) ||
        assignments.some(owner => owner.additionalDeviceIds.includes(app.device.deviceId)) ||
        !canReplaceDeviceAttachment(entry, scope, assignments)) continue;
    available.set(app.device.deviceId, { ...app.device, availability: 'offline' });
  }
  const online = new Set(connected.filter(entry => entry.device.availability !== 'offline').map(entry => entry.device.deviceId));
  return {
    connections: discovery.connections,
    devices: inventory.devices.map(device => ['ios', 'android'].includes(device.platform ?? '') || ['printer', 'peripheral'].includes(device.kind)
      ? { ...device, availability: online.has(device.deviceId) ? 'online' as const : 'offline' as const } : device),
    available: [...available.values()],
  };
}

export function attachAgentDevice(storage: FileStorageManager, scope: DeviceSettingsScope,
  loadAssignments: () => Promise<EmployeeDeviceAssignment[]>, input: unknown, registry: RegisteredDeviceCatalog) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join(',') !== 'device_id' ||
      typeof (input as {device_id?: unknown}).device_id !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test((input as {device_id: string}).device_id)) throw new DeviceSettingsError('Invalid device attachment input', 400);
  const deviceId = (input as {device_id: string}).device_id;
  const operation = mutation.catch(() => {}).then(async () => {
    await scope.assertCurrent();
    const assignments = await loadAssignments();
    const inventory = resolveEmployeeDeviceInventory(registry, assignments, scope);
    // A saved app surface remains a registered device while its window is closed.
    // Explicit reattachment keeps its exact original route; live capture/input
    // still revalidate that window through registeredAppWindow.
    const retained = (await read(storage, scope.workspaceId)).find(entry => entry.device.deviceId === deviceId);
    const app = retainedAppDevice(retained, scope);
    const phone = app ?? (await discoverAgentPhones(scope, registry)).phones.find(entry => entry.device.deviceId === deviceId);
    if (!phone) throw new DeviceSettingsError('Reconnect this device to the original host.', 409);
    if (assignments.some(entry => entry.employeeId !== inventory.assignment.employeeId && entry.additionalDeviceIds.includes(deviceId)))
      throw new DeviceSettingsError('This phone is already assigned to another employee.', 409);
    {
      const phones = await read(storage, scope.workspaceId);
      const existing = phones.findIndex(entry => entry.device.deviceId === deviceId);
      if (existing >= 0 && !canReplaceDeviceAttachment(phones[existing], scope, assignments))
        throw new DeviceSettingsError('This phone is already assigned to another employee.', 409);
      if (existing >= 0 && !isDeepStrictEqual(phones[existing].connection, phone.connection))
        throw new DeviceSettingsError('Original device routing changed.', 409);
      if (existing < 0 && phones.length >= 160) throw new DeviceSettingsError('This workspace has reached its phone attachment limit.', 409);
      await scope.assertCurrent();
      await storage.put<Stored>(namespace, scope.workspaceId, { version: 1,
        phones: existing < 0 ? [...phones, { ...phone, employeeId: inventory.assignment.employeeId }] :
          phones.map((entry, index) => index === existing ? { ...phone, employeeId: inventory.assignment.employeeId } : entry) });
    }
    const updated = await loadAssignments();
    return getAgentDeviceSettings(storage, scope, updated, registry);
  });
  mutation = operation;
  return operation;
}

/** Forget only an explicitly attached peripheral. This does not delete the
 * native device, revoke account trust, or change the primary computer. */
export function detachAgentDevice(storage: FileStorageManager, scope: DeviceSettingsScope,
  loadAssignments: () => Promise<EmployeeDeviceAssignment[]>, deviceId: string,
  registry: RegisteredDeviceCatalog) {
  if (typeof deviceId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(deviceId))
    throw new DeviceSettingsError('Invalid device registration', 400);
  const operation = mutation.catch(() => {}).then(async () => {
    await scope.assertCurrent();
    const assignments = await loadAssignments();
    const { assignment } = resolveEmployeeDeviceInventory(registry, assignments, scope);
    if (deviceId === assignment.primaryLaptopDeviceId)
      throw new DeviceSettingsError('The primary computer cannot be removed here.', 409);
    const phones = await read(storage, scope.workspaceId);
    const phone = phones.find(entry => entry.device.deviceId === deviceId);
    if (phone && (phone.employeeId !== assignment.employeeId || phone.employeeId !== scope.employeeId ||
        phone.primaryLaptopDeviceId !== scope.primaryLaptopDeviceId))
      throw new DeviceSettingsError('Original peripheral owner required.', 409);
    if (!phone && assignment.additionalDeviceIds.includes(deviceId))
      throw new DeviceSettingsError('This device is managed by its original assignment.', 409);
    if (phone) {
      await scope.assertCurrent();
      await storage.put<Stored>(namespace, scope.workspaceId,
        { version: 1, phones: phones.filter(entry => entry !== phone) });
      // Revoke the private catalogue projection too, so a removed attachment
      // cannot remain dispatchable through an already loaded registry object.
      const definition = registry.devices.find(entry => entry.descriptor.deviceId === deviceId);
      if (definition?.workspaceIds.length === 1 && definition.workspaceIds[0] === scope.workspaceId) {
        registry.devices.splice(registry.devices.indexOf(definition), 1);
        const runtime = registry.runtimeRegistrations.findIndex(entry => entry.deviceId === deviceId);
        if (runtime >= 0) registry.runtimeRegistrations.splice(runtime, 1);
      }
    }
    return getAgentDeviceSettings(storage, scope, await loadAssignments(), registry);
  });
  mutation = operation;
  return operation;
}

/** Register any already-authorized visual device surface through the same serialized
 * attachment store. Stable logical identity survives a control-app window relaunch. */
export function registerAgentDevice(storage: FileStorageManager, scope: DeviceSettingsScope,
  loadAssignments: () => Promise<EmployeeDeviceAssignment[]>, input: Record<string,unknown>,
  registry: RegisteredDeviceCatalog) {
  const operation = mutation.catch(() => {}).then(async () => {
    await scope.assertCurrent();
    const assignments = await loadAssignments();
    const {assignment} = resolveEmployeeDeviceInventory(registry, assignments, scope);
    const device = await prepareAppDevice(scope, input);
    const phones = await read(storage, scope.workspaceId);
    const existing = phones.findIndex(entry => entry.device.deviceId === device.device.deviceId);
    if (existing >= 0 && (!canReplaceDeviceAttachment(phones[existing], scope, assignments) ||
        phones[existing].connection.transport !== 'app'))
      throw new DeviceSettingsError('Original device owner required.', 409);
    if (existing < 0 && (phones.length >= 160 || registry.devices.some(entry => entry.descriptor.deviceId === device.device.deviceId) ||
        assignments.some(entry => entry.additionalDeviceIds.includes(device.device.deviceId))))
      throw new DeviceSettingsError('Device identity is already registered or the attachment limit was reached.', 409);
    const attachment = {...device,employeeId:assignment.employeeId};
    const definition = {descriptor:device.device,workspaceIds:[scope.workspaceId]};
    const runtime = {deviceId:device.device.deviceId,connection:device.connection,availability:'unknown' as const};
    const candidate = normalizeRegisteredDeviceCatalog({
      devices:[...registry.devices.filter(entry => entry.descriptor.deviceId !== runtime.deviceId),definition],
      runtimeRegistrations:[...registry.runtimeRegistrations.filter(entry => entry.deviceId !== runtime.deviceId),runtime]});
    const updatedAssignments = assignments.map(entry => entry.employeeId === assignment.employeeId
      ? {...entry,additionalDeviceIds:[...new Set([...entry.additionalDeviceIds,runtime.deviceId])]} : entry);
    validateEmployeeDeviceRegistrations(candidate.devices.filter(entry => entry.workspaceIds.includes(scope.workspaceId))
      .map(entry => entry.descriptor),updatedAssignments,updatedAssignments.map(entry => entry.employeeId));
    // Revalidate the exact native window and employee immediately before committing metadata.
    await prepareAppDevice(scope,input); await scope.assertCurrent();
    await storage.put<Stored>(namespace,scope.workspaceId,{version:1,phones:existing < 0 ? [...phones,attachment] :
      phones.map((entry,index) => index === existing ? attachment : entry)});
    const definitionIndex = registry.devices.findIndex(entry => entry.descriptor.deviceId === runtime.deviceId);
    if (definitionIndex < 0) registry.devices.push(definition); else registry.devices[definitionIndex] = definition;
    const runtimeIndex = registry.runtimeRegistrations.findIndex(entry => entry.deviceId === runtime.deviceId);
    if (runtimeIndex < 0) registry.runtimeRegistrations.push(runtime); else registry.runtimeRegistrations[runtimeIndex] = runtime;
    return getAgentDeviceSettings(storage,scope,await loadAssignments(),registry);
  });
  mutation = operation; return operation;
}
