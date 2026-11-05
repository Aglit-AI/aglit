import { normalizeRegisteredDeviceCatalog, projectRegisteredDevice, type RegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import type { Attachment, DeviceSettingsScope } from './agent-device-settings';
import { LocalhostDeviceControlAdapter } from './localhost-device-control-adapter';

/** OS-provisioned registrations only. Neither the renderer nor the remote proxy
 * accepts endpoint URLs, tokens, host identities or manifests as attachment input. */
export async function discoverLocalhostAdapters(scope: DeviceSettingsScope, registry: RegisteredDeviceCatalog): Promise<Attachment[]> {
  const configuration = process.env.AGLIT_DEVICE_ADAPTER_REGISTRATIONS;
  if (!configuration) return [];
  if (configuration.length > 256 * 1024) throw Error('Invalid host-local adapter configuration');
  const entries: unknown = JSON.parse(configuration);
  if (!Array.isArray(entries) || entries.length > 128) throw Error('Invalid host-local adapter configuration');
  const found: Attachment[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).sort().join(',') !== 'connection,device,workspaceId')
      throw Error('Invalid provisioned adapter registration');
    if (entry.workspaceId !== scope.workspaceId || entry.connection?.hostDeviceId !== scope.primaryLaptopDeviceId) continue;
    if (entry.connection.transport !== 'local_adapter') throw Error('Expected localhost adapter transport');
    const descriptor = projectRegisteredDevice(entry.device);
    if (!['phone', 'tablet', 'peripheral'].includes(descriptor.kind)) throw Error('Invalid adapter device kind');
    const existing = registry.devices.find(d => d.descriptor.deviceId === descriptor.deviceId);
    const runtime = registry.runtimeRegistrations.find(d => d.deviceId === descriptor.deviceId);
    if (existing && (existing.workspaceIds[0] !== scope.workspaceId || !runtime ||
        JSON.stringify(runtime.connection) !== JSON.stringify(entry.connection)))
      throw Error('Adapter registration conflicts with original device routing');
    const validated = normalizeRegisteredDeviceCatalog({ devices: existing ? registry.devices :
      [...registry.devices, { descriptor, workspaceIds: [scope.workspaceId] }],
      runtimeRegistrations: runtime ? registry.runtimeRegistrations : [...registry.runtimeRegistrations,
        { deviceId: descriptor.deviceId, connection: entry.connection, availability: 'unknown' }] });
    const connection = validated.runtimeRegistrations.find(d => d.deviceId === descriptor.deviceId)!.connection;
    if (connection.transport !== 'local_adapter') throw Error('Expected localhost adapter');
    const manifest = await new LocalhostDeviceControlAdapter(connection).manifest();
    if (descriptor.capabilities.some(capability => capability === 'pointer_input' ?
      !manifest.input.includes('tap') || !manifest.input.includes('swipe') : capability === 'text_input' ?
      !manifest.input.includes('text') || !manifest.input.includes('key') : capability === 'hardware_buttons' ?
      !manifest.input.includes('button') : capability !== 'screen_view'))
      throw Error('Provisioned capabilities exceed adapter support');
    found.push({ employeeId: '', agentId: scope.agentId, primaryLaptopDeviceId: scope.primaryLaptopDeviceId,
      device: descriptor, connection });
  }
  if (new Set(found.map(d => d.device.deviceId)).size !== found.length ||
      new Set(found.map(d => JSON.stringify(d.connection))).size !== found.length) throw Error('Ambiguous adapter registrations');
  await scope.assertCurrent();
  return found;
}
