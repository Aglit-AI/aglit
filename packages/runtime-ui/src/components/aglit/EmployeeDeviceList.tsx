import { useEffect, useState } from 'react';
import { Laptop, MonitorSmartphone, Printer, Smartphone, Tablet } from 'lucide-react';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';

import { p1_employeeTools } from '../../generated/tool-client';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { resolveEmployeeSettingsTarget } from './employee-settings-target';
import { selectEmployeeDeviceInventory } from './employee-device-menu.model';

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
export function EmployeeDeviceList({ deviceId, employeeName, selected, knownDevices = [] }: {
  deviceId: string;
  employeeName: string;
  selected: boolean;
  knownDevices?: readonly DeviceSummary[];
}) {
  const [inventory, setInventory] = useState<{ key: string; devices: RegisteredDeviceDescriptor[] } | null>(null);
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const scopeKey = JSON.stringify([deviceId, epoch]);

  useEffect(() => {
    // Opening the employee menu must not start pairing with every other host.
    if (!selected) return;
    let active = true;
    void (async () => {
      const scope = await resolveEmployeeSettingsTarget(deviceId);
      if (!active) return;
      const result = await p1_employeeTools.employee(
        { action: 'list_devices', employee_id: scope.employeeId },
        'Show registered devices on the employee computer row',
        { deviceId, employeeId: scope.employeeId, persistExecution: false }
      );
      if (!active || !result.success || result.isError) return;
      setInventory({ key: scopeKey, devices: selectEmployeeDeviceInventory(result.data, scope) });
    })().catch(() => { /* Retain the already-authorized roster summary. */ });
    return () => { active = false; };
  }, [deviceId, selected, scopeKey]);

  const devices = (inventory?.key === scopeKey ? inventory.devices : knownDevices)
    .filter(device => device.deviceId !== deviceId);
  if (!devices.length) return null;
  return <span aria-label={`Other devices for ${employeeName}`} className="contents">
    {devices.map(device => {
      const label = device.displayName + (device.availability === 'offline' ? ' (Offline)' : '');
      return <span key={device.deviceId} title={label} aria-label={label}
        className={`inline-flex min-w-0 max-w-full items-center gap-1.5 ${device.availability === 'offline' ? 'opacity-40' : ''}`}>
        <DeviceIcon device={device} />
        <span className="min-w-0 break-words">{label}</span>
      </span>;
    })}
  </span>;
}
