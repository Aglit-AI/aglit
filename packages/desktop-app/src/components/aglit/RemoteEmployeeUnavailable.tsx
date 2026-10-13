import { useWorkspace } from '@/hooks/useWorkspace';

import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';
import { RemoteEmployeeSelector, toEmployeeNameFromDevice } from './RemoteEmployeeSelector';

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
  const { workspaces, refreshWorkspaces, refreshing } = useWorkspace({
    includeAllRemoteReferences: true,
  });
  const selectedDevice = devices.find(device => device.deviceId === selectedDeviceId);
  const employeeName = selectedDevice ? toEmployeeNameFromDevice(selectedDevice) : undefined;
  return (
    <div className="safe-area-container flex min-h-screen flex-col bg-[#fbfbfc] text-neutral-950">
      <nav aria-label="Employees" className="flex items-center border-b border-neutral-200 px-6 py-4">
        <RemoteEmployeeSelector
          devices={devices}
          selectedDeviceId={selectedDeviceId ?? ''}
          onSelectDevice={onSelect}
          onRefreshDevices={onRefresh}
          workspaces={workspaces}
          onRefresh={refreshWorkspaces}
          refreshing={refreshing}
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
