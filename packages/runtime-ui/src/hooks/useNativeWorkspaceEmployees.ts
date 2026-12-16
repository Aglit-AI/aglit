import { useEffect, useState } from 'react';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { p1_employeeTools } from '../generated/tool-client';
import { nativeWorkspaceAvailable } from '../api/native-workspace-transport';
import { useNativeWorkspaceStore } from '../stores/nativeWorkspaceStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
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
  const profileError = useNativeWorkspaceStore(state => state.profileError);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!nativeWorkspaceAvailable() || peer) return;
    let current = true;
    pending ??= readComputers().finally(() => { pending = undefined; });
    void pending.then(() => { if (current) { setDevices(computers); setError(discoveryNotice); } }).catch(() => { if (current) setError('Other computers are unavailable'); });
    return () => { current = false; };
  }, [peer, refresh]);
  function select(deviceId: string) {
    const computer = computers.find(device => device.deviceId === deviceId);
    if (!computer) return false;
    const current = useNativeWorkspaceStore.getState().selected;
    const switching = computer.local ? Boolean(current) : current?.deviceId !== computer.deviceId;
    const route = useRemoteRouteStore.getState();
    if (switching && route.view === 'chat') {
      // Clear the old session before changing transports. Native peers use
      // the local shell and own their device scope outside the browser URL.
      route.pushRoute({
        view: 'new-chat', sessionId: null, sessionInitEmployeeId: null,
        deviceId: null, employeeId: computer.employeeId, mode: 'text',
      });
    }
    // Discovery already authenticated the device and its employee. Profile
    // settings can load while the selected desktop opens.
    useNativeWorkspaceStore.getState().select(computer.local ? null : {
      deviceId,
      agent: { id: computer.employeeId, name: computer.name },
    });
    usePageStore.getState().setCurrentView('new-chat');
    return true;
  }
  return { computers: nativeWorkspaceAvailable() ? devices : [], peer, error: peer ? profileError : error,
    select, retry: () => {
      if (peer) useNativeWorkspaceStore.getState().loadProfile();
      else setRefresh(value => value + 1);
    } };
}
