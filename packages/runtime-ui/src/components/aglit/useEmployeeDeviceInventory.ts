import { useQuery } from '@tanstack/react-query';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { DEVICE_INVENTORY_MAX_AGE_MS } from '../../stores/remoteDeviceInventoryStore';
import { p1_employeeTools } from '../../generated/tool-client';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { resolveEmployeeSettingsTarget } from './employee-settings-target';
import { selectEmployeeDeviceInventory } from './employee-device-menu.model';

export type EmployeeDeviceInventoryState = {
  value?: unknown;
  notice?: string;
  retry?: () => void;
};

const inventoryOptions = {
  staleTime: DEVICE_INVENTORY_MAX_AGE_MS,
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
};

/** Share reads between the header and fullscreen picker, scoped to the authenticated host. */
export function useEmployeeDeviceInventory(open: boolean, deviceId?: string | null): EmployeeDeviceInventoryState {
  const identity = useTaskQueryIdentity(deviceId);
  const authReady = useRemoteScopeStore(state => state.authReady);
  const ownerId = useRemoteScopeStore(state => deviceId && state.activeContext?.deviceId === deviceId
    ? state.activeContext?.resolvedEmployeeId : undefined);
  const ready = Boolean(deviceId && authReady && identity.ready);
  const key = ['employee-devices', identity.key, deviceId, ownerId];
  const read = async (scope: { deviceId: string; employeeId: string }, own: boolean) => {
    const result = await p1_employeeTools.employee(
      own ? { action: 'list_devices', employee_id: scope.employeeId } : { action: 'list_devices' },
      own ? 'Read selected employee devices' : 'Read devices across employees',
      { deviceId: scope.deviceId, employeeId: scope.employeeId, persistExecution: false }
    );
    if (!result.success || result.isError) throw Error('Device inventory unavailable');
    selectEmployeeDeviceInventory(result.data, scope);
    return result.data;
  };
  const local = useQuery({
    ...inventoryOptions,
    queryKey: [...key, 'selected'],
    enabled: open && ready,
    queryFn: async () => {
      if (!deviceId) throw Error('Select a computer');
      const scope = ownerId ? { deviceId, employeeId: ownerId } : await resolveEmployeeSettingsTarget(deviceId);
      return { scope, value: await read(scope, true) };
    },
  });
  const scope = local.data?.scope;
  const fleet = useQuery({
    ...inventoryOptions,
    queryKey: [...key, 'fleet', scope?.employeeId],
    enabled: open && ready && !!scope && !local.isFetching && !local.isError,
    queryFn: () => {
      if (!scope) throw Error('Select an employee');
      return read(scope, false);
    },
  });
  if (!ready) return {};
  const failed = local.isError ? local : fleet.isError ? fleet : undefined;
  const busy = local.isFetching || fleet.isFetching;
  return {
    value: fleet.dataUpdatedAt >= local.dataUpdatedAt ? fleet.data ?? local.data?.value : local.data?.value,
    notice: busy ? (local.data ? 'Updating devices…' : 'Loading devices…')
      : failed ? 'Some devices may be missing.' : undefined,
    retry: failed && !busy ? () => { void failed.refetch(); } : undefined,
  };
}
