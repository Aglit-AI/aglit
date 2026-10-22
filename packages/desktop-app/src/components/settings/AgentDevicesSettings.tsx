import { useCallback, useEffect, useState } from 'react';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';

type Inventory = { devices: RegisteredDeviceDescriptor[]; available: RegisteredDeviceDescriptor[] };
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
      setError(failure instanceof Error ? failure.message : 'Unable to attach this phone.');
    } finally { setBusy(false); }
  };
  return <div className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-4 text-xs text-neutral-800 sm:p-5">
    <div>
      <h3 className="font-semibold text-neutral-950">Phones</h3>
      <p className="mt-2 text-neutral-500">Add an iPhone connected to this employee’s computer.</p>
    </div>
    {error && <p role="alert" className="text-amber-800">{error}</p>}
    {inventory?.devices.some(device => device.kind === 'phone') && <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 px-3">
      {inventory.devices.filter(device => device.kind === 'phone').map(device => <li key={device.deviceId} className="flex items-center justify-between gap-3 py-3">
        <span>{device.displayName}</span><span className="text-neutral-500">{device.availability === 'online' ? 'Connected' : device.availability === 'offline' ? 'Disconnected' : 'Attached'}</span>
      </li>)}
    </ul>}
    <div className="space-y-3">
      <label className="block text-neutral-600">Connected iPhone
        <select value={selected} onChange={event => setSelected(event.target.value)} disabled={busy || !inventory?.available.length}
          className="mt-2 block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-neutral-900">
          {!inventory?.available.length && <option value="">{busy ? 'Finding connected phones…' : 'No unattached iPhone connected'}</option>}
          {inventory?.available.map(device => <option key={device.deviceId} value={device.deviceId}>{device.displayName}</option>)}
        </select>
      </label>
      <div className="flex gap-2">
        <button type="button" className={buttonClass} disabled={busy || !selected} onClick={() => void attach()}>{busy ? 'Connecting…' : 'Add device'}</button>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void load()}>Refresh</button>
      </div>
    </div>
  </div>;
}
