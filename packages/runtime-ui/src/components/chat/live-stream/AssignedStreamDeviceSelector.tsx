import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { AssignedDevicePicker } from './AssignedDevicePicker';
import { AssignedDeviceIcon, CurrentDevicePill, type CurrentDeviceSummary } from './CurrentDevicePill';
import { DesktopPlatformIcon, normalizeDesktopPlatform } from '../shared/DesktopPlatformIcon';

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
  const screens = devices.filter(device => device.capabilities.includes('screen_view'));
  const selected = screens.find(device => device.deviceId === selectedId);
  const peripherals = devices.filter(device => !device.capabilities.includes('screen_view'));
  if (error || devices.length === 0) return <CurrentDevicePill
    device={selected ?? currentDevice ?? { displayName: 'Current device' }} notice={error} />;
  return (
    <div className="flex min-w-0 items-center gap-2">
      {screens.length > 0 ? (
        <AssignedDevicePicker devices={screens} selectedId={selectedId} onSelect={onSelect}>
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
            <span className="block min-w-0 max-w-40 truncate text-xs leading-4">{selected?.displayName ?? 'Select device'}</span>
          </span>
        </AssignedDevicePicker>
      ) : <CurrentDevicePill device={currentDevice ?? { displayName: 'Current device' }} />}
      {peripherals.length > 0 ? (
        <details className="relative text-xs text-neutral-900">
          <summary className="flex h-10 cursor-pointer items-center rounded-full border border-neutral-200 bg-white px-2.5">
            Other devices ({peripherals.length})
          </summary>
          <ul
            aria-label="Assigned peripheral capabilities"
            className="absolute right-0 z-50 border border-neutral-200 bg-neutral-100 text-neutral-900 shadow-lg mt-2 max-h-64 w-64 max-w-[80vw] overflow-y-auto rounded-2xl p-3"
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
        </details>
      ) : null}
    </div>
  );
}
