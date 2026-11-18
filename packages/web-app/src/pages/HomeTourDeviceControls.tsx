import { useId, useRef, useState, type ReactNode } from 'react';
import { BatteryFull, Signal, Wifi } from 'lucide-react';
import { AssignedStreamDeviceSelector, EmployeeSelectorTriggerContent, employeeSelectorTriggerClassName } from '@aglit-ai/runtime-ui/homepage-demo';
import { tourEmployees } from './homepageTourFixtures';

type DemoEmployee = (typeof tourEmployees)[number];

export function HomeTourContextSelectors({ employee, deviceId, onEmployee, onDevice }: {
  employee: DemoEmployee;
  deviceId: string;
  onEmployee: (employee: DemoEmployee) => void;
  onDevice: (deviceId: string) => void;
}) {
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const device = employee.devices.find(option => option.deviceId === deviceId) ?? employee.devices[0];
  const devices = employee.devices.map(option => ({
    ...option,
    platform: option.kind === 'phone' ? (option.deviceId === 'jules-pixel' ? 'android' : 'ios')
      : option.deviceId === 'jules-windows' ? 'win' : 'mac',
  } as const));

  return (
    <div className="home-tour-selector-row" role="group" aria-label="Chat context controls">
      <div className="home-tour-employee" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }} onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          setOpen(false);
          trigger.current?.focus();
        }
      }}>
        <button ref={trigger} type="button" aria-label="Select employee" aria-expanded={open}
          aria-controls={menuId} title={employee.name} className={employeeSelectorTriggerClassName} onClick={() => setOpen(value => !value)}>
          <EmployeeSelectorTriggerContent label={employee.name} open={open} />
        </button>
        <div id={menuId} className="home-tour-employee-options" hidden={!open}>
          {tourEmployees.map(option => (
            <button key={option.id} type="button" aria-pressed={option.id === employee.id} onClick={() => {
              onEmployee(option);
              setOpen(false);
              trigger.current?.focus();
            }}>{option.name}</button>
          ))}
        </div>
      </div>
      <AssignedStreamDeviceSelector devices={devices} selectedId={device.deviceId} onSelect={onDevice} error={null} />
    </div>
  );
}

export function PhoneDemoFrame({ label, lockScreen = false, children }: {
  label: string;
  lockScreen?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="home-tour-phone" data-screen={lockScreen ? 'lock' : 'app'} role="group" aria-label={label}>
      <div className="home-tour-phone-screen">
        <div className="home-tour-island" aria-hidden="true" />
        <div className="home-tour-phone-status" aria-hidden="true">
          <span>{lockScreen ? '' : '9:41'}</span>
          <span><Signal size={14} /><Wifi size={13} /><BatteryFull size={18} /></span>
        </div>
        {children}
      </div>
    </div>
  );
}
