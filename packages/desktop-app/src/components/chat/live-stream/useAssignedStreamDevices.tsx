import { useEffect, useState } from 'react';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { getRuntimeAPI } from '../../../api/runtime-api';

export function useAssignedStreamDevices(scope: {
  enabled: boolean;
  sessionId?: string | null;
  agentId?: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
}) {
  const { enabled, sessionId, agentId, workspaceId, deviceId } = scope;
  const [devices, setDevices] = useState<RegisteredDeviceDescriptor[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setDevices([]);
    setSelectedId(null);
    setError(null);
    if (!enabled || !sessionId || !agentId || !workspaceId || !deviceId) return;
    const controller = new AbortController();
    void getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.LIST_EMPLOYEE_STREAM_DEVICES, {
      input: { sessionId, agentId, workspaceId, deviceId },
      transport: 'http',
      signal: controller.signal,
    }).then(result => {
      if (controller.signal.aborted) return;
      setDevices(result.devices);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Assigned devices are unavailable');
    });
    return () => controller.abort();
  }, [enabled, sessionId, agentId, workspaceId, deviceId]);

  const selected = devices.find(device => device.deviceId === (selectedId ?? deviceId)) ?? null;
  return { devices, selected, selectedId, setSelectedId, error };
}

export function AssignedStreamDeviceSelector({ devices, selectedId, onSelect, error }: {
  devices: readonly RegisteredDeviceDescriptor[];
  selectedId: string | null | undefined;
  onSelect: (deviceId: string) => void;
  error: string | null;
}) {
  const screens = devices.filter(device => device.capabilities.includes('screen_view'));
  const selected = screens.find(device => device.deviceId === selectedId);
  if (!screens.length) return error ? <span role="status" className="text-xs text-slate-300">{error}</span> : null;
  return (
    <label className="flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-white/15 bg-slate-900 px-2 text-xs text-white">
      {selected?.icon ? <img src={selected.icon} alt="" className="h-5 w-5 shrink-0 object-contain" /> : null}
      <select
        aria-label="Assigned device"
        className="min-h-10 max-w-40 bg-transparent text-sm outline-none"
        value={selectedId ?? ''}
        onChange={event => onSelect(event.target.value)}
      >
        {screens.map(device => (
          <option className="bg-slate-900" key={device.deviceId} value={device.deviceId}
            disabled={device.availability === 'offline'}>
            {device.displayName}{device.availability === 'offline' ? ' · Offline' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
