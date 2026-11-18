import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { AssignedDevicePicker } from './AssignedDevicePicker';
import { AssignedDeviceIcon, CurrentDevicePill, type CurrentDeviceSummary } from './CurrentDevicePill';
import { DesktopPlatformIcon, normalizeDesktopPlatform } from '../shared/DesktopPlatformIcon';
import { useRef, useState } from 'react';
import { AnchoredMenu } from '../../AnchoredMenu';
import { useNativeWorkspaceDevices } from '../../../hooks/useNativeWorkspaceDevices';
import { useNativeLocalDeviceId } from '../../../hooks/useNativeLocalDeviceId';

export function AssignedStreamDeviceSelector({
  devices,
  selectedId,
  onSelect,
  error,
  currentDevice,
}: {
  devices: readonly RegisteredDeviceDescriptor[];
  selectedId: string | null | undefined;
  onSelect: (deviceId: string) => void;
  error: string | null;
  currentDevice?: CurrentDeviceSummary;
}) {
  const localDeviceId = useNativeLocalDeviceId();
  const workspace = useNativeWorkspaceDevices();
  const availableDevices = [...new Map([...workspace.computers, ...devices].map(device => [device.deviceId, device])).values()];
  const selectDevice = (deviceId: string) => {
    const computer = workspace.computers.find(device => device.deviceId === deviceId);
    if (computer && (computer.local ? Boolean(workspace.peer) : deviceId !== workspace.peer?.deviceId)) {
      void workspace.select(deviceId); return;
    }
    onSelect(deviceId);
  };
  const [peripheralsOpen, setPeripheralsOpen] = useState(false);
  const peripheralsAnchor = useRef<HTMLButtonElement>(null);
  const screens = availableDevices.filter(device => device.capabilities.includes('screen_view'));
  const effectiveSelectedId = selectedId ?? workspace.peer?.deviceId ?? localDeviceId;
  const selected = screens.find(device => device.deviceId === effectiveSelectedId);
  const peripherals = devices.filter(device => !device.capabilities.includes('screen_view'));
  if (screens.length === 0) return <CurrentDevicePill
    device={selected ?? currentDevice ?? { displayName: 'Current device' }} notice={error} />;
  return (
    <div className="flex min-w-0 items-center gap-2">
      {screens.length > 0 ? (
        <AssignedDevicePicker devices={screens} selectedId={effectiveSelectedId} onSelect={selectDevice}
          notice={workspace.error ?? error} onRetry={workspace.peer ? undefined : workspace.retry} pending={workspace.switching}>
          {normalizeDesktopPlatform(selected?.platform) !== 'other' ? (
            <DesktopPlatformIcon
              platform={normalizeDesktopPlatform(selected?.platform)}
              className="h-3.5 w-3.5 shrink-0 text-neutral-700"
            />
          ) : selected?.icon ? (
            <AssignedDeviceIcon src={selected.icon} className="h-3.5 w-3.5" />
          ) : (
            <AssignedDeviceIcon className="h-3.5 w-3.5" />
          )}
          <span className="flex min-w-0 flex-col">
            <span className="text-[10px] font-medium leading-3 text-neutral-500">Device</span>
            <span className="flex min-w-0 max-w-56 items-center gap-1 text-xs leading-4">
              <span className="truncate">{selected?.displayName ?? 'Select device'}</span>
              {selected?.deviceId === localDeviceId && localDeviceId ? <span className="shrink-0 text-neutral-500">(This Device)</span> : null}
            </span>
          </span>
        </AssignedDevicePicker>
      ) : <CurrentDevicePill device={currentDevice ?? { displayName: 'Current device' }} />}
      {workspace.switching ? <span role="status" className="text-xs text-neutral-500">Connecting…</span> : null}
      {peripherals.length > 0 ? (
        <div className="text-xs text-neutral-900">
          <button ref={peripheralsAnchor} type="button" onClick={() => setPeripheralsOpen(open => !open)}
            aria-haspopup="dialog" aria-expanded={peripheralsOpen}
            className="flex h-10 cursor-pointer items-center whitespace-nowrap rounded-full border border-neutral-200 bg-white px-2.5">
            Other devices ({peripherals.length})
          </button>
          <AnchoredMenu isOpen={peripheralsOpen} anchorRef={peripheralsAnchor} mobilePresentation="popover"
            onClose={() => setPeripheralsOpen(false)} widthClassName="w-64" bodyClassName="p-3">
          <ul
            aria-label="Assigned peripheral capabilities"
            className="max-h-64 overflow-y-auto text-neutral-900"
          >
            {peripherals.map(device => (
              <li key={device.deviceId} className="flex items-start gap-2 py-2">
                <AssignedDeviceIcon src={device.icon} />
                <div className="min-w-0">
                  <div className="break-words font-medium">{device.displayName}</div>
                  {device.capabilityLabels?.length ? (
                    <div className="mt-1 text-neutral-600">
                      {device.capabilityLabels.join(' · ')}
                    </div>
                  ) : null}
                  {device.availability === 'offline' ? (
                    <div className="mt-1 text-neutral-500">Offline</div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          </AnchoredMenu>
        </div>
      ) : null}
    </div>
  );
}
