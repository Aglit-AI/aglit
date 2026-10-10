import { RemoteDeviceSelector, type RemoteHeaderDeviceOption } from './RemoteDeviceSelector';

export function RemoteEmployeeUnavailable({
  devices,
  selectedDeviceId,
  onSelect,
  onRefresh,
  onRetry,
}: {
  devices: readonly RemoteHeaderDeviceOption[];
  selectedDeviceId: string | null;
  onSelect: (deviceId: string) => void;
  onRefresh: () => void | Promise<void>;
  onRetry: () => void;
}) {
  const employeeName = devices.find(device => device.deviceId === selectedDeviceId)?.deviceName;
  return (
    <div className="safe-area-container flex min-h-screen flex-col bg-[#fbfbfc] text-neutral-950">
      <nav aria-label="Employees" className="flex items-center border-b border-neutral-200 px-6 py-4">
        <RemoteDeviceSelector
          devices={devices}
          selectedDeviceId={selectedDeviceId ?? ''}
          onChange={onSelect}
          onRefreshDevices={onRefresh}
        />
      </nav>
      <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
        <h1 className="text-xl font-semibold">{employeeName || 'This employee'} is unavailable</h1>
        <p className="max-w-md text-sm text-neutral-600">
          We can’t connect right now. You can switch employees above or try connecting again.
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700"
        >
          Retry connection
        </button>
      </main>
    </div>
  );
}
