import { useEffect, useId, useState } from 'react';
import { ChevronRight, Laptop, MonitorSmartphone, Printer, Smartphone, Tablet } from 'lucide-react';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';

import { buildRemoteAccessViewPath } from '../../config/api';
import { p1_employeeTools } from '../../generated/tool-client';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { readDeviceViewLaunchIntent } from '../../utils/deviceViewLaunchIntent';
import { resolveEmployeeSettingsTarget } from './employee-settings-target';
import { employeeDeviceViewHref, selectEmployeeDeviceInventory } from './employee-device-menu.model';

function DeviceIcon({ device }: { device: RegisteredDeviceDescriptor }) {
  const [failedIcon, setFailedIcon] = useState<string>();
  if (device.icon && device.icon !== failedIcon)
    return <img src={device.icon} alt="" className="h-4 w-4 shrink-0 object-contain" onError={() => setFailedIcon(device.icon)} />;
  const Icon = device.kind === 'laptop' ? Laptop : device.kind === 'phone' ? Smartphone :
    device.kind === 'tablet' ? Tablet : device.kind === 'printer' ? Printer : MonitorSmartphone;
  return <Icon size={16} className="shrink-0" aria-hidden="true" />;
}

type Inventory = {
  key: string;
  employeeId: string;
  devices: RegisteredDeviceDescriptor[];
};

/** Read the same canonical employee registry as agent discovery; never probe or attach hardware here. */
export function EmployeeDeviceList({ deviceId, employeeName, selected, onSelect }: {
  deviceId: string;
  employeeName: string;
  selected: boolean;
  onSelect(): void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [failureKey, setFailureKey] = useState<string>();
  const [revision, setRevision] = useState(0);
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const scopeKey = JSON.stringify([deviceId, epoch, revision]);
  const listId = useId();
  const current = inventory?.key === scopeKey ? inventory : null;
  const failed = failureKey === scopeKey;

  useEffect(() => {
    if (!expanded) return;
    setFailureKey(undefined);
    let active = true;
    void (async () => {
      const scope = await resolveEmployeeSettingsTarget(deviceId);
      if (!active) return;
      const result = await p1_employeeTools.employee(
        { action: 'list_devices', employee_id: scope.employeeId },
        'Show registered devices for the selected employee',
        { deviceId, employeeId: scope.employeeId, persistExecution: false }
      );
      if (!active) return;
      if (!result.success || result.isError) throw Error('Device inventory unavailable');
      const devices = selectEmployeeDeviceInventory(result.data, scope);
      setInventory({ key: scopeKey, employeeId: scope.employeeId, devices });
    })().catch(() => { if (active) setFailureKey(scopeKey); });
    return () => { active = false; };
  }, [deviceId, expanded, scopeKey]);

  const intent = readDeviceViewLaunchIntent({ employeeId: current?.employeeId, deviceId });
  return <div className="px-3 pb-1 pt-1">
    <button type="button" aria-expanded={expanded} aria-controls={listId}
      aria-label={`Devices for ${employeeName}`}
      onClick={() => setExpanded(value => !value)}
      className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-medium text-neutral-600 hover:bg-neutral-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-neutral-500">
      <ChevronRight size={14} className={`shrink-0 transition ${expanded ? 'rotate-90' : ''}`} aria-hidden="true" />
      <span>Devices{current ? ` (${current.devices.length})` : ''}</span>
    </button>
    {expanded && <div id={listId}>
      {failed ? <div className="px-2 pb-2 text-xs text-neutral-500">
        <p role="status">Couldn’t load devices. Connect to this employee and try again.</p>
        <button type="button" className="mt-1 min-h-9 font-medium underline" onClick={() => setRevision(value => value + 1)}>Retry devices</button>
      </div> : !current ? <p role="status" className="px-2 py-2 text-xs text-neutral-500">Loading devices…</p> :
        current.devices.length === 0 ? <p className="px-2 py-2 text-xs text-neutral-500">No assigned devices.</p> :
        <ul aria-label={`Devices assigned to ${employeeName}`} className="ml-3 space-y-0.5 border-l border-neutral-200 pl-2">
          {current.devices.map(device => {
            const viewable = device.capabilities.includes('screen_view');
            const offline = device.availability === 'offline';
            const viewOnly = viewable && !device.capabilities.some(capability =>
              ['pointer_input', 'text_input', 'hardware_buttons'].includes(capability));
            const active = selected && (intent.registeredDeviceId
              ? intent.registeredDeviceId === device.deviceId : device.deviceId === deviceId);
            const content = <><DeviceIcon device={device} /><span className="min-w-0 flex-1">
              <span className="block truncate">{device.displayName}</span>
              {(offline || viewOnly || !viewable) && <span className="block text-[10px] text-neutral-500">
                {offline ? 'Offline' : !viewable ? 'No viewer' : 'View only'}
              </span>}
            </span>{active && <span className="text-[10px] text-neutral-500">Selected</span>}</>;
            const className = `flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-xs ${active ? 'bg-neutral-200/70 text-neutral-950' : 'text-neutral-700'}`;
            return <li key={device.deviceId}>{viewable && !offline ?
              <a href={employeeDeviceViewHref(buildRemoteAccessViewPath(deviceId, { page: 'new-chat' }),
                { deviceId, employeeId: current.employeeId }, device.deviceId)}
                aria-current={active ? 'page' : undefined} onClick={onSelect}
                className={className + ' hover:bg-neutral-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-neutral-500'}>{content}</a> :
              <span className={className + ' opacity-60'}>{content}</span>}
            </li>;
          })}
        </ul>}
    </div>}
  </div>;
}
