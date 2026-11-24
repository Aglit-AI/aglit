import { useEffect, useState } from 'react';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

type Device = components['schemas']['PublicApiRemoteDesktopDevice'];
type DeviceState = { status: 'loading' | 'error' } | { status: 'ready'; devices: Device[] };

const platformNames: Record<NonNullable<Device['platform']>, string> = {
  mac: 'macOS', win: 'Windows', linux: 'Linux', ios: 'iOS', android: 'Android',
};

export function AccountSecuritySettings() {
  const [state, setState] = useState<DeviceState>({ status: 'loading' });
  const [requestVersion, setRequestVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const client = createDesktopPublicApiClient();
        const result = await client.invoke('/users/me/devices', {}, { signal: controller.signal });
        if (result.success !== true || !Array.isArray(result.devices)) throw new Error('Device inventory unavailable');
        const devices = (result.devices as Device[]).filter(device =>
          device.registrationType === 'personal' && device.enabled === true && !device.localOnly
        );
        if (!controller.signal.aborted) setState({ status: 'ready', devices });
      } catch {
        if (!controller.signal.aborted) setState({ status: 'error' });
      }
    };
    void load();
    return () => controller.abort();
  }, [requestVersion]);

  return <div className="space-y-6">
    <section aria-label="Active sign-ins">
      <h3 className="text-sm font-semibold">Active sign-ins</h3>
      <p className="mt-1 text-sm text-neutral-600">Account-wide session activity and sign-out aren’t available here yet.</p>
    </section>
    <section aria-label="Anywhere Access devices">
      <h3 className="text-sm font-semibold">Anywhere Access devices</h3>
      <p className="mt-1 text-sm text-neutral-600">Computers enrolled to act for your account.</p>
      {state.status === 'loading' && <p role="status" className="mt-3 text-sm">Loading devices…</p>}
      {state.status === 'error' && <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <p role="alert">Couldn’t load enrolled devices.</p>
        <button type="button" className="min-h-11 rounded-lg border px-3 focus-visible:ring-2" onClick={() => {
          setState({ status: 'loading' });
          setRequestVersion(version => version + 1);
        }}>Retry</button>
      </div>}
      {state.status === 'ready' && (state.devices.length === 0
        ? <p className="mt-3 text-sm">No enrolled devices.</p>
        : <ul className="mt-3 divide-y divide-neutral-200 rounded-xl border border-neutral-200">
          {state.devices.map(device => {
            const lastSeen = device.lastSeen && Number.isFinite(Date.parse(device.lastSeen)) ? device.lastSeen : null;
            return <li key={device.deviceId} className="flex flex-wrap justify-between gap-x-4 gap-y-1 p-3 text-sm">
              <span className="min-w-0 break-words font-medium">
                {device.deviceName}{device.platform ? ` · ${platformNames[device.platform]}` : ''}
              </span>
              <span className="text-neutral-600">Last seen: {lastSeen
                ? <time dateTime={lastSeen}>{new Date(lastSeen).toLocaleString()}</time>
                : 'Unknown'}</span>
            </li>;
          })}
        </ul>)}
    </section>
  </div>;
}
