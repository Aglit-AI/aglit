import { useCallback, useEffect, useState } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';

type Inventory = RuntimeApi.AgentDeviceSettings;
const buttonClass = 'rounded-xl border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-800 disabled:opacity-50';

export function AgentDevicesSettings({ agentId }: { agentId: string }) {
  const [inventory, setInventory] = useState<Inventory>();
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true); setError(undefined);
    try {
      const next = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_DEVICES,
        { input: { agentId }, signal });
      if (!signal?.aborted) { setInventory(next); setSelected(next.available[0]?.deviceId ?? ''); }
    } catch (failure) {
      if (!signal?.aborted) setError(failure instanceof Error ? failure.message : 'Unable to find connected devices.');
    } finally { if (!signal?.aborted) setBusy(false); }
  }, [agentId]);
  useEffect(() => {
    setInventory(undefined); setSelected('');
    const controller = new AbortController(); void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  const attach = async () => {
    if (!selected || busy) return;
    setBusy(true); setError(undefined);
    try {
      const next = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.ATTACH_AGENT_DEVICE,
        { input: { agentId, device_id: selected } });
      setInventory(next); setSelected(next.available[0]?.deviceId ?? '');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to attach this device.');
    } finally { setBusy(false); }
  };
  return <div className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-4 text-xs text-neutral-800 sm:p-5">
    <div>
      <h3 className="font-semibold text-neutral-950">Phones and simulators</h3>
      <p className="mt-2 leading-5 text-neutral-500">Connect a phone by USB and approve its trust request, or select an existing iOS simulator or connected Android emulator on this computer’s original host. Registered devices are available in the chat’s device menu and Anywhere Access. Start offline simulators on their host before viewing them.</p>
    </div>
    {error && <p role="alert" className="text-amber-800">{error}</p>}
    {inventory?.devices.some(device => ['phone', 'tablet'].includes(device.kind)) && <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 px-3">
      {inventory.devices.filter(device => ['phone', 'tablet'].includes(device.kind)).map(device => <li key={device.deviceId} className="flex items-center justify-between gap-3 py-3">
        <span>{device.displayName}</span><span className="text-neutral-500">{device.availability === 'online' ? 'Connected' : device.availability === 'offline' ? 'Disconnected' : 'Attached'}</span>
      </li>)}
    </ul>}
    <div className="space-y-3">
      <label className="block text-neutral-600">Phone or existing simulator
        <select value={selected} onChange={event => setSelected(event.target.value)} disabled={busy || !inventory?.available.length}
          className="mt-2 block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-neutral-900">
          {!inventory?.available.length && <option value="">{busy ? 'Finding devices…' : 'No unregistered devices found'}</option>}
          {inventory?.available.map(device => <option key={device.deviceId} value={device.deviceId}>{device.displayName}{device.availability === 'offline' ? ' — Offline' : ''}</option>)}
        </select>
      </label>
      <div className="flex gap-2">
        <button type="button" className={buttonClass} disabled={busy || !selected} onClick={() => void attach()}>{busy ? 'Connecting…' : 'Add device'}</button>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void load()}>Refresh</button>
      </div>
    </div>
    <div className="space-y-2 leading-5 text-neutral-500">
      {inventory?.connections?.map(connection => <p key={connection.platform}
        className={connection.status === 'unavailable' ? 'text-amber-800' : undefined}>
        <span className="font-medium">{connection.platform === 'ios' ? 'iPhone' : 'Android'}: </span>{connection.message}
      </p>)}
      {inventory?.devices.some(device => device.kind === 'phone') && <p>Choose a phone from the device menu in a chat to view its screen, tap, swipe and type.</p>}
    </div>
    {!inventory && !busy && <button type="button" className={buttonClass} onClick={() => void load()}>Try again</button>}
  </div>;
}
