import { createHash } from 'node:crypto';
import type { RuntimeApi } from '@aglit-ai/types';
import { normalizeRegisteredDeviceCatalog, projectRegisteredDevice, type RegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import { AndroidTool } from '../tool/first-party-providers/android/tools/android-tool';
import { rewriteTartGuestBridgeUrl } from '../tool/first-party-providers/common/tart-guest-gateway';
import type { Attachment, DeviceSettingsScope } from './agent-device-settings';
import { hostPhoneBridgeConfiguration } from './host-phone-bridge';

type Status = RuntimeApi.AgentDeviceSettings['connections'][number];
const canonicalUdid = (id: string) => id.replace(/-/g, '').toLowerCase();

/** Probe only OS-provisioned endpoints on this employee's original physical host.
 * Neither the renderer nor a remote viewer can supply an address or native identifier.
 */
export async function discoverAgentPhones(scope: DeviceSettingsScope, registry: RegisteredDeviceCatalog) {
  await scope.assertCurrent();
  const registered = normalizeRegisteredDeviceCatalog(registry);
  const runtimes = registered.runtimeRegistrations.filter(entry => entry.connection.hostDeviceId === scope.primaryLaptopDeviceId);
  const iosOrigins = [...new Set(runtimes.flatMap(entry => entry.connection.transport === 'ios_bridge'
    ? [entry.connection.bridgeUrl.replace(/\/$/, '')] : []))];
  const adbOrigins = [...new Set(runtimes.flatMap(entry => entry.connection.transport === 'adb'
    ? [JSON.stringify([entry.connection.host, entry.connection.port])] : []))];
  // A failed iPhone receipt must not suppress an independently configured Android.
  let iosConfigured = true;
  const adbOrigin = process.env.AGLIT_ANDROID_ADB_HOST?.trim();
  const base = (platform: 'ios' | 'android', identity: string, displayName: string, connection: Attachment['connection']) => {
    const existing = registered.runtimeRegistrations.filter(entry => platform === 'ios'
      ? entry.connection.transport === 'ios_bridge' && canonicalUdid(entry.connection.udid) === identity
      : entry.connection.transport === 'adb' && entry.connection.serial === identity);
    if (existing.length > 1 || existing.some(entry => entry.connection.hostDeviceId !== scope.primaryLaptopDeviceId ||
        registered.devices.find(device => device.descriptor.deviceId === entry.deviceId)?.workspaceIds[0] !== scope.workspaceId)) return [];
    // A registered phone keeps its exact native routing; discovery cannot rebind it.
    if (existing[0] && JSON.stringify(existing[0].connection) !== JSON.stringify(connection)) return [];
    const deviceId = existing[0]?.deviceId || `device-${platform}-` + createHash('sha256')
      .update(scope.primaryLaptopDeviceId + ':' + identity).digest('hex').slice(0, 24);
    const device = registered.devices.find(entry => entry.descriptor.deviceId === deviceId)?.descriptor || projectRegisteredDevice({
      deviceId, displayName: displayName.slice(0, 100).trim() || (platform === 'ios' ? 'iPhone' : 'Android phone'),
      kind: 'phone', platform, capabilities: ['screen_view', 'pointer_input', 'text_input', 'hardware_buttons'],
    });
    return [{ employeeId: '', agentId: scope.agentId, primaryLaptopDeviceId: scope.primaryLaptopDeviceId, device, connection }];
  };
  const probes = await Promise.allSettled([
    (async (): Promise<Attachment[]> => {
      const bridge = hostPhoneBridgeConfiguration();
      const iosOrigin = bridge.bridgeUrl || (iosOrigins.length === 1 ? iosOrigins[0] : undefined);
      iosConfigured = Boolean(iosOrigin);
      if (!iosOrigin) return [];
      const url = new URL(rewriteTartGuestBridgeUrl(iosOrigin));
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          url.pathname !== '/' || url.search || url.hash) throw Error('Invalid configured phone bridge');
      const response = await fetch(new URL('/devices', url), { redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: bridge.token ? { authorization: `Bearer ${bridge.token}` } : {} });
      if (!response.ok) throw Error('Phone bridge unavailable');
      const payload = await response.json();
      if (payload.ok !== true || !Array.isArray(payload.devices) || payload.devices.length > 16) throw Error('Invalid phone inventory');
      const seen = new Set<string>();
      return payload.devices.flatMap((phone: { udid?: unknown; name?: unknown; trustedHostAttached?: unknown }) => {
        if (typeof phone.udid !== 'string' || !/^(?:[a-fA-F0-9]{8}-?[a-fA-F0-9]{16}|[a-fA-F0-9]{40})$/.test(phone.udid) ||
            ![true, 'true'].includes(phone.trustedHostAttached as boolean | string)) return [];
        const udid = canonicalUdid(phone.udid);
        if (seen.has(udid)) throw Error('Ambiguous phone inventory');
        seen.add(udid);
        const existing = runtimes.find(entry => entry.connection.transport === 'ios_bridge' && canonicalUdid(entry.connection.udid) === udid);
        return base('ios', udid, typeof phone.name === 'string' ? phone.name : 'iPhone',
          existing?.connection as Attachment['connection'] || { transport: 'ios_bridge',
            hostDeviceId: scope.primaryLaptopDeviceId, udid: phone.udid, bridgeUrl: url.origin });
      });
    })(),
    (async (): Promise<Attachment[]> => {
      if (!adbOrigin && adbOrigins.length !== 1) return [];
      let endpoint: { host: string; port: number };
      if (adbOrigin) {
        const url = new URL(`tcp://${adbOrigin}`);
        if (url.username || url.password || url.pathname || url.search || url.hash || !url.hostname) throw Error('Invalid configured ADB bridge');
        endpoint = { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 5037) };
      } else {
        const [host, port] = JSON.parse(adbOrigins[0]); endpoint = { host, port };
      }
      if (!Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535) throw Error('Invalid ADB port');
      const phones = await new AndroidTool().listRegisteredDevices(endpoint);
      if (phones.length > 16) throw Error('Invalid phone inventory');
      const seen = new Set<string>();
      return phones.flatMap(phone => {
        if (phone.state !== 'device' || phone.serial.startsWith('emulator-') ||
            !/^[A-Za-z0-9._:%+-]{1,256}$/.test(phone.serial)) return [];
        if (seen.has(phone.serial)) throw Error('Ambiguous phone inventory');
        seen.add(phone.serial);
        return base('android', phone.serial, phone.model?.replace(/_/g, ' ') || 'Android phone',
          { transport: 'adb', hostDeviceId: scope.primaryLaptopDeviceId, serial: phone.serial, ...endpoint });
      });
    })(),
  ]);
  await scope.assertCurrent();
  const configured = [iosConfigured, Boolean(adbOrigin || adbOrigins.length === 1)];
  const connections: Status[] = probes.map((probe, index) => ({
    platform: index === 0 ? 'ios' : 'android',
    status: !configured[index] ? 'unconfigured' : probe.status === 'fulfilled' ? 'ready' : 'unavailable',
    message: !configured[index]
      ? index === 0 ? 'Set up the iPhone bridge on this computer’s original host.' : 'Set up Android platform tools on this computer’s original host.'
      : probe.status === 'rejected' ? 'The phone connection is unavailable. Check the original host and reconnect the phone.'
        : index === 0 ? 'Connect an iPhone and trust this computer. Control also requires the development bridge.'
          : 'Connect an Android phone, enable USB debugging and authorize this computer.',
  }));
  return { phones: probes.flatMap(probe => probe.status === 'fulfilled' ? probe.value : []).slice(0, 16), connections };
}
