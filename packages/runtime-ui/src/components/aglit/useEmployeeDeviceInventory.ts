import { useEffect, useState } from 'react';
import { p1_employeeTools } from '../../generated/tool-client';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { resolveEmployeeSettingsTarget } from './employee-settings-target';
import { selectEmployeeDeviceInventory } from './employee-device-menu.model';

export type EmployeeDeviceInventoryState = { value?: unknown; error?: string };

/** Read once per open menu through its already authenticated employee.
 * The runtime owns peer routing, admission and saved assignments.
 */
export function useEmployeeDeviceInventory(enabled: boolean, deviceId?: string | null): EmployeeDeviceInventoryState {
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const authReady = useRemoteScopeStore(state => state.authReady);
  const ownerId = useRemoteScopeStore(state => deviceId && state.activeContext?.deviceId === deviceId
    ? state.activeContext?.resolvedEmployeeId : undefined);
  const key = JSON.stringify([deviceId,ownerId,epoch]);
  const [snapshot,setSnapshot] = useState<{key:string;value?:unknown;error?:string}>();
  useEffect(() => {
    if (!enabled || !deviceId || !authReady) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const scope = ownerId ? {deviceId,employeeId:ownerId} : await resolveEmployeeSettingsTarget(deviceId);
        if (!active) return;
        // Render the current employee promptly; an offline peer must not hold it up.
        const options={deviceId,employeeId:scope.employeeId,persistExecution:false};
        const own=await p1_employeeTools.employee({action:'list_devices',employee_id:scope.employeeId},
          'Read the selected employee saved device assignments',options);
        if(!own.success || own.isError) throw Error('Device inventory unavailable');
        selectEmployeeDeviceInventory(own.data,scope);
        if(!active) return;
        setSnapshot({key,value:own.data});
        const result=await p1_employeeTools.employee({action:'list_devices'},
          'Read other employees saved devices through the existing private channel',options);
        if(!result.success || result.isError) throw Error('Device inventory unavailable');
        selectEmployeeDeviceInventory(result.data,scope);
        if(active) setSnapshot({key,value:result.data});
      } catch {
        if (active) setSnapshot(previous => ({key,
          ...(previous?.key === key ? {value:previous.value} : {}),
          error:'Devices unavailable'}));
      } finally {
        if (active) timer=setTimeout(refresh,15000);
      }
    };
    void refresh();
    return () => { active=false; if(timer) clearTimeout(timer); };
  }, [enabled,deviceId,ownerId,epoch,authReady,key]);
  return snapshot?.key === key ? snapshot : {};
}
