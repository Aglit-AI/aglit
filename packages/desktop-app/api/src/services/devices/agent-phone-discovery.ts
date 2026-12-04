import { isDeepStrictEqual } from 'node:util';
import { discoverAppDeviceSurfaces } from './app-device-surfaces';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readCustomerGuestLocalOwner } from '../user/customer-guest-local-owner';
import { createHash } from 'node:crypto';
import type { RuntimeApi } from '@aglit-ai/types';
import { normalizeRegisteredDeviceCatalog, projectRegisteredDevice, type RegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import { AndroidTool } from '../tool/first-party-providers/android/tools/android-tool';
import { rewriteTartGuestBridgeUrl } from '../tool/first-party-providers/common/tart-guest-gateway';
import type { Attachment, DeviceSettingsScope } from './agent-device-settings';
import { hostPhoneBridgeConfiguration } from './host-phone-bridge';
import { discoverIosSimulators } from './ios-simulator-discovery';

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
  let iosMessage: string | undefined;
  const iosControlHints = new Set<string>();
  const adbOrigin = process.env.AGLIT_ANDROID_ADB_HOST?.trim();
  // An already-authorized USB phone on the original native computer needs
  // no guest-network bridge or caller-supplied endpoint.
  const localAdb = !adbOrigin && adbOrigins.length === 0 && !readCustomerGuestLocalOwner() &&
    getLocalSessionDeviceId() === scope.primaryLaptopDeviceId ? new AndroidTool().localAdbEndpoint() : null;
  const base = (platform: 'ios' | 'android', identity: string, displayName: string, connection: Attachment['connection'],
    avdName?: string) => {
    const existing = registered.runtimeRegistrations.filter(entry => platform === 'ios'
      ? entry.connection.transport === 'ios_bridge' && canonicalUdid(entry.connection.udid) === identity
      : entry.connection.transport === 'adb' && entry.connection.serial === identity);
    if (existing.length > 1 || existing.some(entry => entry.connection.hostDeviceId !== scope.primaryLaptopDeviceId ||
        !registered.devices.some(device => device.descriptor.deviceId === entry.deviceId))) return [];
    // A registered phone keeps its exact native routing; discovery cannot rebind it.
    if (existing[0] && !isDeepStrictEqual(existing[0].connection, connection)) return [];
    const deviceId = existing[0]?.deviceId || `device-${platform}-` + createHash('sha256')
      .update(scope.primaryLaptopDeviceId + ':' + identity + (avdName ? ':' + avdName : '')).digest('hex').slice(0, 24);
    const saved = registered.devices.find(entry => entry.descriptor.deviceId === deviceId)?.descriptor;
    if (saved && (Boolean(saved.runtime) !== Boolean(avdName) || saved.runtime?.avdName !== avdName)) return [];
    const device = saved || projectRegisteredDevice({
      deviceId, displayName: avdName ? `${avdName} (Android emulator)` :
        displayName.slice(0, 100).trim() || (platform === 'ios' ? 'iPhone' : 'Android phone'),
      kind: 'phone', platform, capabilities: ['screen_view', 'pointer_input', 'text_input', 'hardware_buttons'],
      ...(avdName ? { runtime: { kind: 'android_emulator', nativeId: identity,
        hostDeviceId: scope.primaryLaptopDeviceId, avdName } } : {}),
    });
    return [{  employeeId: scope.employeeId, primaryLaptopDeviceId: scope.primaryLaptopDeviceId, device, connection }];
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
      const physical = async () => {
      const response = await fetch(new URL('/devices?includeControl=1', url), { redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: bridge.token ? { authorization: `Bearer ${bridge.token}` } : {} });
      if (!response.ok) throw Error('Phone bridge unavailable');
      const raw: unknown = await response.json();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid phone inventory');
      const payload = raw as { ok?: unknown; devices?: unknown };
      if (payload.ok !== true || !Array.isArray(payload.devices) || payload.devices.length > 16) throw Error('Invalid phone inventory');
      const seen = new Set<string>();
      return payload.devices.flatMap((phone: { udid?: unknown; name?: unknown; trustedHostAttached?: unknown; controlState?: unknown }) => {
        if (typeof phone.udid !== 'string' || !/^(?:[a-fA-F0-9]{8}-?[a-fA-F0-9]{16}|[a-fA-F0-9]{40})$/.test(phone.udid) ||
            ![true, 'true'].includes(phone.trustedHostAttached as boolean | string)) return [];
        const udid = canonicalUdid(phone.udid);
        if (phone.controlState === 'tunnel-unavailable') {
          iosControlHints.add('For iPhone input, unlock the phone and check USB pairing, Developer Mode, and the host developer tunnel.');
        } else if (phone.controlState === 'unavailable') {
          iosControlHints.add('An iPhone control session is unavailable. Check the host WebDriverAgent setup.');
        } else if (phone.controlState === 'not-started') {
          iosControlHints.add('iPhone video and input start separately. Open the stream and verify a tap after registration.');
        }
        if (seen.has(udid)) throw Error('Ambiguous phone inventory');
        seen.add(udid);
        const existing = runtimes.find(entry => entry.connection.transport === 'ios_bridge' && canonicalUdid(entry.connection.udid) === udid);
        return base('ios', udid, typeof phone.name === 'string' ? phone.name : 'iPhone',
          existing?.connection as Attachment['connection'] || { transport: 'ios_bridge',
            hostDeviceId: scope.primaryLaptopDeviceId, udid: phone.udid, bridgeUrl: url.origin });
      });
      };
      const inventories = await Promise.allSettled([physical(), discoverIosSimulators(scope, registered, url,
        bridge.token ? { authorization: `Bearer ${bridge.token}` } : {})]);
      if (inventories[0].status === 'rejected' &&
          (inventories[1].status === 'rejected' || inventories[1].value.length === 0)) throw Error('iOS inventory unavailable');
      if (inventories[1].status === 'rejected') iosMessage = 'Simulator discovery is unavailable on this host. Update the original host bridge when its current device owner releases control.';
      else if (inventories[0].status === 'rejected') iosMessage = 'Existing simulators are available; the physical iPhone bridge is unavailable.';
      return inventories.flatMap(result => result.status === 'fulfilled' ? result.value : []);
    })(),
    (async (): Promise<Attachment[]> => {
      if (!adbOrigin && adbOrigins.length !== 1 && !localAdb) return [];
      let endpoint: { host: string; port: number };
      if (adbOrigin) {
        const url = new URL(`tcp://${adbOrigin}`);
        if (url.username || url.password || url.pathname || url.search || url.hash || !url.hostname) throw Error('Invalid configured ADB bridge');
        endpoint = { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 5037) };
      } else if (localAdb) {
        endpoint = localAdb;
      } else {
        const [host, port] = JSON.parse(adbOrigins[0]); endpoint = { host, port };
      }
      if (!Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535) throw Error('Invalid ADB port');
      const android = new AndroidTool();
      const signal = AbortSignal.timeout(20000);
      const phones = await android.listRegisteredDevices(endpoint, signal);
      if (phones.length > 16) throw Error('Invalid phone inventory');
      const seen = new Set<string>();
      const found: Attachment[] = [];
      const emulators: typeof phones = [];
      for (const phone of phones) {
        if (phone.state !== 'device' || !/^[A-Za-z0-9._:%+-]{1,256}$/.test(phone.serial)) continue;
        if (seen.has(phone.serial)) throw Error('Ambiguous phone inventory');
        seen.add(phone.serial);
        if (phone.serial.startsWith('emulator-')) {
          if (/^emulator-[0-9]+$/.test(phone.serial)) emulators.push(phone);
          continue;
        }
        // Preserve physical discovery: no new shell/property probe is required.
        found.push(...base('android', phone.serial, phone.model?.replace(/_/g, ' ') || 'Android phone',
          { transport: 'adb', hostDeviceId: scope.primaryLaptopDeviceId, serial: phone.serial, ...endpoint }));
      }
      // Two workers share the whole Android discovery deadline. A bad emulator
      // never hides another emulator or the already-discovered physical phones.
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(2, emulators.length) }, async () => {
        while (!signal.aborted && next < emulators.length) {
          const phone = emulators[next++];
          try {
            const connection = { ...endpoint, serial: phone.serial };
            if (!await android.isRegisteredEmulator(connection, signal)) continue;
            const avdName = await android.registeredEmulatorName(connection, signal);
            found.push(...base('android', phone.serial, phone.model || 'Android emulator',
              { transport: 'adb', hostDeviceId: scope.primaryLaptopDeviceId, ...connection, avdName }, avdName));
          } catch {
            // Unidentified or timed-out virtual devices are not offered for attachment.
          }
        }
      }));
      return found;
    })(),
  ]);
  await scope.assertCurrent();
  const configured = [iosConfigured, Boolean(adbOrigin || adbOrigins.length === 1 || localAdb)];
  const connections: Status[] = probes.map((probe, index) => ({
    platform: index === 0 ? 'ios' : 'android',
    status: !configured[index] ? 'unconfigured' : probe.status === 'fulfilled' ? 'ready' : 'unavailable',
    message: !configured[index]
      ? index === 0 ? 'Set up the iPhone bridge on this computer’s original host.' : 'Set up Android platform tools on this computer’s original host.'
      : probe.status === 'rejected' ? 'The phone connection is unavailable. Check the original host and reconnect the phone.'
        : index === 0 ? iosMessage ?? ([...iosControlHints].join(' ') || 'Connect an iPhone or select an existing iOS simulator on this original host.')
          : 'Connect and authorize an Android phone, or connect an already configured emulator on this original host.',
  }));
  const apps = await discoverAppDeviceSurfaces(scope, registered);
  return { phones: [...probes.flatMap(probe => probe.status === 'fulfilled' ? probe.value : []), ...apps], connections };
}
