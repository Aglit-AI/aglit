import { useEffect, useState } from 'react';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import type { ApiAgent } from '../types/api';
import { p1_employeeTools } from '../generated/tool-client';
import { nativeWorkspaceAvailable, nativeWorkspaceResponse } from '../api/native-workspace-transport';
import { waitForScopedRequest } from '../api/scoped-remote-transport';
import { useNativeWorkspaceStore } from '../stores/nativeWorkspaceStore';
import { usePageStore } from '../stores/pageStore';

type Computer = { deviceId: string; employeeId: string; name: string; local: boolean; devices: RegisteredDeviceDescriptor[] };
let computers: Computer[] = [];
let pending: Promise<void> | undefined;
let discoveryNotice: string | null = null;
async function readComputers() {
  const result = await p1_employeeTools.employee({ action: 'list' }, 'List enrolled computers', { persistExecution: false });
  const value = result.data as { success?: boolean; action?: string; self?: unknown; teammates?: unknown[]; employees?: unknown[]; partial?: boolean; unavailable_devices?: Array<{device_id?: string; device_name?: string}> } | undefined;
  if (!result.success || result.isError || value?.success !== true || value.action !== 'list' || !value.self)
    throw Error('Enrolled computers are unavailable');
  const rows = [value.self, ...(value.teammates ?? []), ...(value.employees ?? [])];
  const next: Computer[] = [];
  for (const entry of rows) {
    const row = entry as { employee_id?: string; device_id?: string; name?: string; registered_devices?: RegisteredDeviceDescriptor[] };
    if (typeof row.employee_id !== 'string' || typeof row.device_id !== 'string' || !row.device_id || typeof row.name !== 'string') continue;
    next.push({ deviceId: row.device_id, name: row.name, devices: row.registered_devices ?? [],
      employeeId: row.employee_id, local: entry === value.self });
  }
  computers = [...new Map(next.map(computer => [computer.deviceId, computer])).values()];
  discoveryNotice = value.partial ? 'Some computers are temporarily unavailable.' : null;
}
/** Employee discovery and workspace switching belong to the employee menu only. */
export function useNativeWorkspaceEmployees() {
  const peer = useNativeWorkspaceStore(state => state.selected);
  const [devices, setDevices] = useState(computers);
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!nativeWorkspaceAvailable() || peer) return;
    let current = true;
    pending ??= readComputers().finally(() => { pending = undefined; });
    void pending.then(() => { if (current) { setDevices(computers); setError(discoveryNotice); } }).catch(() => { if (current) setError('Other computers are unavailable'); });
    return () => { current = false; };
  }, [peer, refresh]);
  async function select(deviceId: string) {
    const computer = computers.find(device => device.deviceId === deviceId);
    if (!computer || switching) return false;
    const originalSelection = useNativeWorkspaceStore.getState().selected;
    setSwitching(true); setError(null);
    try {
      if (computer.local) {
        // Returning to the original runtime only releases the selected peer.
        useNativeWorkspaceStore.getState().select(null);
      } else {
        const path = `/agents/${encodeURIComponent(computer.employeeId)}`;
        const signal = AbortSignal.timeout(20_000);
        const response = await waitForScopedRequest(
          nativeWorkspaceResponse(deviceId, 'GET', path, undefined, { signal }),
          signal,
        );
        if (!response.ok) throw new Error('Employee unavailable');
        const { agent } = await response.json() as { agent?: ApiAgent };
        if (agent?.id !== computer.employeeId || typeof agent.name !== 'string') {
          throw new Error('Selected employee unavailable');
        }
        if (useNativeWorkspaceStore.getState().selected !== originalSelection) return false;
        useNativeWorkspaceStore.getState().select({ deviceId, agent });
      }
      usePageStore.getState().setCurrentView('new-chat');
      return true;
    } catch { setError('Could not connect to that computer. Try again.'); return false; }
    finally { setSwitching(false); }
  }
  return { computers: nativeWorkspaceAvailable() ? devices : [], peer, error, switching, select, retry: () => setRefresh(value => value + 1) };
}
