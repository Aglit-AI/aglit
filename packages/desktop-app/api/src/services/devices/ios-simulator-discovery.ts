import { isDeepStrictEqual } from 'node:util';
import { localSimulatorAdapter } from './local-ios-simulators';
import { createHash } from 'node:crypto';
import { projectRegisteredDevice, type RegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import type { Attachment, DeviceSettingsScope } from './agent-device-settings';

/** Read only the already admitted original-host bridge; caller URLs are never accepted. */
export async function discoverIosSimulators(scope: DeviceSettingsScope, registry: RegisteredDeviceCatalog,
  origin: URL, headers: Record<string, string>): Promise<Attachment[]> {
  const local = localSimulatorAdapter({ hostDeviceId: scope.primaryLaptopDeviceId, bridgeUrl: origin.origin });
  const raw: unknown = local ? await local.list() : await (async () => {
    const response = await fetch(new URL('/simulators', origin), { redirect: 'error', headers,
      signal: AbortSignal.timeout(15000) });
    if (response.status === 404) throw Error('Original host bridge needs simulator support; update its existing runtime when device ownership permits.');
    if (!response.ok) throw Error('Simulator inventory unavailable');
    return response.json();
  })();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid simulator inventory');
      const payload = raw as { ok?: unknown; devices?: unknown };
  if (payload.ok !== true || !Array.isArray(payload.devices) || payload.devices.length > 128)
    throw Error('Invalid simulator inventory');
  const seen = new Set<string>();
  return payload.devices.map((value: Record<string, unknown>): Attachment | null => {
    if (!value || typeof value.udid !== 'string' || value.udid !== value.udid.toUpperCase() ||
        !/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/.test(value.udid) ||
        typeof value.runtimeId !== 'string' || !/^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9-]+$/.test(value.runtimeId) ||
        typeof value.name !== 'string' || !value.name.trim() || value.name.length > 100 ||
        !['Booted', 'Shutdown'].includes(String(value.state)) || !['phone', 'tablet'].includes(String(value.kind)) ||
        !Array.isArray(value.capabilities) || !value.capabilities.includes('screen_view') ||
        value.capabilities.some(capability => !['screen_view', 'pointer_input', 'text_input', 'hardware_buttons'].includes(capability)))
      throw Error('Invalid simulator descriptor');
    if (seen.has(value.udid)) throw Error('Duplicate simulator identity');
    seen.add(value.udid);
    const existing = registry.runtimeRegistrations.filter(entry => entry.connection.transport === 'ios_bridge' &&
      entry.connection.udid.toUpperCase() === value.udid);
    if (existing.length > 1) throw Error('Ambiguous simulator registration');
    const connection: Attachment['connection'] = { transport: 'ios_bridge', hostDeviceId: scope.primaryLaptopDeviceId,
      udid: value.udid, bridgeUrl: origin.origin, simulatorRuntimeId: value.runtimeId };
    if (existing[0] && !isDeepStrictEqual(existing[0].connection, connection)) return null;
    const deviceId = existing[0]?.deviceId ?? 'device-ios-simulator-' + createHash('sha256')
      .update(JSON.stringify([scope.primaryLaptopDeviceId, value.udid, value.runtimeId])).digest('hex').slice(0, 24);
    const saved = registry.devices.find(entry => entry.descriptor.deviceId === deviceId);
    if (saved && (saved.workspaceIds[0] !== scope.workspaceId || saved.descriptor.runtime?.kind !== 'ios_simulator')) return null;
    const device = projectRegisteredDevice({ deviceId, displayName: `${value.name} (iOS simulator)`, kind: value.kind,
      platform: 'ios', capabilities: value.capabilities, runtime: { kind: 'ios_simulator', nativeId: value.udid,
        hostDeviceId: scope.primaryLaptopDeviceId, runtimeId: value.runtimeId } });
    return {  employeeId: scope.employeeId, primaryLaptopDeviceId: scope.primaryLaptopDeviceId,
      device: { ...device, availability: value.state === 'Booted' ? 'online' as const : 'offline' as const }, connection };
  }).filter((value: Attachment | null): value is Attachment => value !== null);
}
