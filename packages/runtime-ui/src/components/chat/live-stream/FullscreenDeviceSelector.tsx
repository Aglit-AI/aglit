import { useState } from 'react';
import { navigateWithinApp } from '../../../utils/appNavigation';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { useEmployeeDeviceInventory } from '../../aglit/useEmployeeDeviceInventory';
import { employeeDeviceViewHref } from '../../aglit/employee-device-menu.model';
import { AssignedDevicePicker } from './AssignedDevicePicker';
import { AssignedDeviceIcon } from './CurrentDevicePill';

type EmployeeInventory = {
  employee_id: string;
  device_id: string;
  name?: string;
  devices: RegisteredDeviceDescriptor[];
};

/** One fullscreen control for the authenticated employee/device inventory. */
export function FullscreenDeviceSelector({ deviceId, employeeId, devices, selectedId, onSelect, rotated = false }: {
  deviceId?: string | null;
  employeeId?: string | null;
  devices: readonly RegisteredDeviceDescriptor[];
  selectedId?: string | null;
  onSelect: (deviceId: string) => void;
  /** The viewer turned the stream; match the other turned dock actions. */
  rotated?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const inventory = useEmployeeDeviceInventory(open, deviceId);
  const computers = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const result = inventory.value as { success?: boolean; action?: string; employees?: EmployeeInventory[] } | undefined;
  const employees = result?.success === true && result.action === 'list_devices' && Array.isArray(result.employees)
    ? result.employees : [];
  const groups = employees.filter(employee => employee.employee_id && employee.device_id && Array.isArray(employee.devices));
  if (!groups.some(employee => employee.employee_id === employeeId) && employeeId && deviceId) {
    groups.unshift({ employee_id: employeeId, device_id: deviceId, devices: [...devices] });
  }
  const headers: Record<string, string> = {};
  const owners = new Map<string, EmployeeInventory>();
  const options: RegisteredDeviceDescriptor[] = [];
  for (const employee of groups) {
    const screens = employee.devices.filter(device => device.capabilities.includes('screen_view'));
    const computer = computers.find(computer => computer.deviceId === employee.device_id);
    if (screens[0]) headers[screens[0].deviceId] = employee.name || computer?.deviceName || 'Employee';
    for (const device of screens) {
      if (owners.has(device.deviceId)) continue;
      owners.set(device.deviceId, employee);
      options.push(device);
    }
  }
  const selected = options.find(device => device.deviceId === selectedId) ?? devices.find(device => device.deviceId === selectedId);
  // The stream toolbar is dark; the default card style is for the light composer.
  return <AssignedDevicePicker devices={options} selectedId={selectedId} groupHeaders={headers} appearance="dock" rotated={rotated}
    onOpenChange={setOpen}
    notice={open && !inventory.settled ? 'Loading devices…' : undefined}
    onSelect={nextId => {
      const owner = owners.get(nextId);
      if (!owner || owner.employee_id === employeeId) { onSelect(nextId); return; }
      const url = new URL(employeeDeviceViewHref(window.location.pathname, {
        employeeId: owner.employee_id, deviceId: owner.device_id,
      }, nextId), window.location.origin);
      url.searchParams.set('desktopFullscreen', '1');
      if (!navigateWithinApp(url.href)) window.location.assign(url.href);
    }}>
    {rotated ? (
      <span className="flex flex-col items-center justify-center gap-0.5 leading-none">
        <span className="flex h-5 w-5 items-center justify-center">
          <AssignedDeviceIcon src={selected?.icon} className="h-5 w-5 !text-white" />
        </span>
        <span className="max-w-11 truncate text-[9px] font-medium leading-[11px] tracking-tight opacity-90">{selected?.displayName ?? 'Device'}</span>
      </span>
    ) : <>
      <AssignedDeviceIcon src={selected?.icon} className="h-3.5 w-3.5 !text-white" />
      <span className="flex min-w-0 flex-col">
        <span className="text-[10px] leading-3 text-white/70">Device</span>
        <span className="max-w-32 truncate">{selected?.displayName ?? 'Select device'}</span>
      </span>
    </>}
  </AssignedDevicePicker>;
}
