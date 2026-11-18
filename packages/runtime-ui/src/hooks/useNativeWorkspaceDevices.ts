import { useEffect, useState } from 'react';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import type { ApiAgent } from '../types/api';
import { p1_employeeTools } from '../generated/tool-client';
import { nativeWorkspaceAvailable, nativeWorkspaceResponse } from '../api/native-workspace-transport';
import { useNativeWorkspaceStore } from '../stores/nativeWorkspaceStore';
import { usePageStore } from '../stores/pageStore';

type Computer = RegisteredDeviceDescriptor & { employeeId: string; local: boolean };
let computers: Computer[] = [];
let pending: Promise<void> | undefined;
async function readComputers() {
  const result = await p1_employeeTools.employee({ action: 'list' }, 'List enrolled computers', { persistExecution: false });
  const value = result.data as { success?: boolean; action?: string; self?: unknown; teammates?: unknown[]; employees?: unknown[] } | undefined;
  if (!result.success || result.isError || value?.success !== true || value.action !== 'list' || !value.self)
    throw Error('Enrolled computers are unavailable');
  const rows = [value.self, ...(value.teammates ?? []), ...(value.employees ?? [])];
  const next: Computer[] = [];
  for (const entry of rows) {
    const row = entry as { employee_id?: string; device_id?: string; name?: string; registered_devices?: RegisteredDeviceDescriptor[] };
    if (typeof row.employee_id !== 'string' || typeof row.device_id !== 'string' || !row.device_id || typeof row.name !== 'string') continue;
    const registered = row.registered_devices?.find(device => device.deviceId === row.device_id);
    next.push({ ...(registered ?? { deviceId: row.device_id, displayName: row.name, kind: 'laptop' as const,
      capabilities: ['screen_view', 'pointer_input', 'text_input'] as RegisteredDeviceDescriptor['capabilities'], availability: 'unknown' as const }),
      employeeId: row.employee_id, local: entry === value.self });
  }
  computers = [...new Map(next.map(computer => [computer.deviceId, computer])).values()];
}
export function useNativeWorkspaceDevices() {
  const peer = useNativeWorkspaceStore(state => state.selected);
  const [devices, setDevices] = useState(computers);
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  useEffect(() => {
    if (!nativeWorkspaceAvailable() || peer) return;
    let current = true;
    pending ??= readComputers().finally(() => { pending = undefined; });
    void pending.then(() => { if (current) setDevices(computers); }).catch(() => { if (current) setError('Other computers are unavailable'); });
    return () => { current = false; };
  }, [peer]);
  async function select(deviceId: string) {
    const computer = computers.find(device => device.deviceId === deviceId);
    if (!computer || switching) return false;
    if (computer.local) { useNativeWorkspaceStore.getState().select(null); usePageStore.getState().setCurrentView('new-chat'); return true; }
    setSwitching(true); setError(null);
    try {
      const response = await nativeWorkspaceResponse(deviceId, 'GET', '/agents');
      if (!response.ok) throw Error();
      const value = await response.json() as { agents?: ApiAgent[] };
      const agent = value.agents?.find(entry => entry.id === computer.employeeId);
      if (!agent || typeof agent.name !== 'string') throw Error();
      useNativeWorkspaceStore.getState().select({ deviceId, agent });
      usePageStore.getState().setCurrentView('new-chat');
      return true;
    } catch { setError('Could not connect to that computer. Try again.'); return false; }
    finally { setSwitching(false); }
  }
  return { computers: nativeWorkspaceAvailable() ? devices : [], peer, error, switching, select };
}
