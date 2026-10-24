import { createPublicApiClient, type PublicApiDeviceListResponse } from '@aglit-ai/public-api-client';
import type { OnDeviceComputer } from './runtime';

/** Same public client and inventory contract; native closure is the sole local capability.
 * This is never merged into the remote registry or presented as Anywhere Access enrollment.
 */
export function createOnDevicePublicApiClient(computer: OnDeviceComputer) {
  const localFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== 'https://on-device.aglit.invalid' || url.pathname !== '/api/users/me/devices' ||
      url.search || (init?.method ?? 'GET') !== 'GET') {
      return new Response(JSON.stringify({ error: 'Local operation unavailable' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }
    const state = computer.state();
    const payload: PublicApiDeviceListResponse = {
      success: true, totalDevices: state.configured ? 1 : 0,
      devices: state.configured ? [{ deviceId: state.device_id, deviceName: state.name,
        platform: state.platform === 'web' ? undefined : state.platform,
        registrationType: 'personal', enabled: true, isHealthy: true, shared: false,
        executionTarget: 'on-device-computer', localOnly: true,
        desktopLabel: state.name }] : [],
    };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return createPublicApiClient({ baseUrl: 'https://on-device.aglit.invalid/api', fetch: localFetch, credentials: 'omit' });
}
