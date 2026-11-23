import { useState } from 'react';
import { Laptop, MonitorSmartphone, Printer, Smartphone, Tablet } from 'lucide-react';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';

import { selectEmployeeHostDeviceInventory } from './employee-device-menu.model';
import type { EmployeeDeviceInventoryState } from './useEmployeeDeviceInventory';

type DeviceSummary = Pick<RegisteredDeviceDescriptor, 'deviceId' | 'displayName'> & { platform?: string } &
  Partial<Pick<RegisteredDeviceDescriptor, 'kind' | 'icon' | 'availability' | 'capabilities'>>;

function DeviceIcon({ device }: { device: DeviceSummary }) {
  const [failedIcon, setFailedIcon] = useState<string>();
  if (device.icon && device.icon !== failedIcon)
    return <img src={device.icon} alt="" className="h-3.5 w-3.5 shrink-0 object-contain" onError={() => setFailedIcon(device.icon)} />;
  const Icon = device.kind === 'laptop' ? Laptop : device.kind === 'tablet' ? Tablet :
    device.kind === 'printer' ? Printer : device.kind === 'phone' || ['ios', 'android'].includes(device.platform ?? '')
      ? Smartphone : MonitorSmartphone;
  return <Icon size={14} className="shrink-0" aria-hidden="true" />;
}

/** Device names and icons share the existing computer model row. */
export function EmployeeDeviceList({ deviceId, employeeName, inventory, knownDevices = [], includePrimary = false }: {
  deviceId: string;
  employeeName: string;
  inventory?: EmployeeDeviceInventoryState;
  includePrimary?: boolean;
  knownDevices?: readonly DeviceSummary[];
}) {
  const saved=selectEmployeeHostDeviceInventory(inventory?.value,deviceId);
  const devices=(saved ?? knownDevices).filter(device => includePrimary || device.deviceId !== deviceId);
  const failures=(inventory?.value as {unavailable_devices?:Array<{device_id?:string}>}|undefined)?.unavailable_devices;
  const unavailable=Array.isArray(failures) && failures.some(device => device.device_id === deviceId);
  if (!devices.length && (unavailable || inventory?.error))
    return <span role="status" className="shrink-0 text-[var(--aglit-color-secondary)]" title="Saved devices could not be read">Devices unavailable</span>;
  if (!devices.length) return null;
  return <span className="contents">
    {devices.map(device => {
      const label = device.displayName + (device.availability === 'offline' ? ' (Offline)' : '');
      return <span key={device.deviceId} title={label} aria-label={`${label}, ${employeeName}`}
        className={`inline-flex shrink-0 items-center gap-1.5 ${device.availability === 'offline' ? 'opacity-40' : ''}`}>
        <DeviceIcon device={device} />
        <span>{label}</span>
      </span>;
    })}
  </span>;
}
