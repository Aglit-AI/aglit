import { readDeviceViewLaunchIntent } from '../../../utils/deviceViewLaunchIntent';
import { useEffect, useMemo, useState } from 'react';

import { type RuntimeApi, RuntimeApiEndpoint } from '@aglit-ai/types';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { isCustomerHostGuestView } from '../../../api/customer-host-transport';
import { isElectronDesktopContext } from '../../../config/app-execution-context';
import { getRemotePublicApiAuthHeaders } from '../../../config/api';
import { useDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { useParticipantDesktopSelectionStore } from '../../../stores/participantDesktopSelectionStore';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { formatDeviceTypeLine } from '../../aglit/RemoteEmployeeSelector.model';
import { RemoteRequestGate } from '../../../utils/remoteRequestGate';
import { DesktopPlatformIcon, normalizeDesktopPlatform } from '../shared/DesktopPlatformIcon';

const inventoryRequests = new RemoteRequestGate();

const AssignedDeviceIcon = ({ src, className = 'h-5 w-5' }: { src?: string | null; className?: string }) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (src && src !== failedSrc) {
    return (
      <img
        src={src}
        alt=""
        className={`${className} shrink-0 object-contain`}
        onError={() => setFailedSrc(src)}
      />
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden="true"
      data-testid="assigned-device-icon-fallback"
      className={`${className} shrink-0 text-neutral-600`}
    >
      <rect x="4" y="3" width="16" height="14" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </svg>
  );
};

/** Backend-resolved device owner, independent of the conversation's agent. */
export function useDeviceDesktopEmployeeId(scope: {
  deviceId?: string | null;
}): string | null {
  return useRemoteScopeStore(state => {
    const context = state.activeContext;
    if (!context) return null;
    return context?.deviceId === scope.deviceId
      ? context.resolvedEmployeeId?.trim() || null
      : null;
  });
}

export function useAssignedStreamDevices(scope: {
  enabled: boolean;
  sessionId?: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
  initialDeviceId?: string | null;
}) {
  const { enabled, sessionId, employeeId, deviceId, initialDeviceId } = scope;
  const isVisible = useDocumentVisibility();
  // Selecting another peripheral keeps the same authorized employee inventory.
  const scopeKey = JSON.stringify([sessionId, employeeId, deviceId]);
  const [inventory, setInventory] = useState<{
    scopeKey: string;
    devices: RegisteredDeviceDescriptor[];
    participants: RuntimeApi.ChatDesktopParticipant[];
    ownerEmployeeId?: string;
    primaryLaptopDeviceId?: string;
  }>({ scopeKey, devices: [], participants: [] });
  // A scope change renders before effects run. Never render the previous
  // employee's metadata during that interval.
  const registeredComputers = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const devices = useMemo(() => {
    if (!enabled || inventory.scopeKey !== scopeKey) return [];
    return inventory.devices.map(device => {
      // Older native generations still emit the generic name. Reuse the same
      // authenticated, exact-device hardware metadata as the employee menu.
      if (device.kind !== 'laptop' || device.displayName !== 'Computer') return device;
      const computer = registeredComputers.find(row => row.deviceId === device.deviceId);
      return computer ? { ...device, displayName: formatDeviceTypeLine(computer) } : device;
    });
  }, [enabled, inventory, scopeKey, registeredComputers]);
  const participants = enabled && inventory.scopeKey === scopeKey ? inventory.participants : [];
  const participantSelection = useParticipantDesktopSelectionStore(
    state => state.selections[scopeKey]
  );
  const setParticipantSelection = useParticipantDesktopSelectionStore(state => state.select);
  const selectedParticipant =
    participants.find(participant => participant.deviceId === participantSelection) ??
    participants.find(participant => participant.deviceId === deviceId) ??
    null;
  const selectParticipant = (deviceId: string) => {
    setParticipantSelection(scopeKey, deviceId);
    setSelection({ scopeKey, deviceId: null });
  };
  const [selection, setSelection] = useState<{ scopeKey: string; deviceId: string | null }>({
    scopeKey,
    deviceId: initialDeviceId ?? null,
  });
  const requestedSelectedId =
    selection.scopeKey === scopeKey ? selection.deviceId : (initialDeviceId ?? null);
  const setSelectedId = (deviceId: string | null) => setSelection({ scopeKey, deviceId });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setInventory(current =>
      current.scopeKey === scopeKey ? current : { scopeKey, devices: [], participants: [] }
    );
    setSelection(current =>
      current.scopeKey === scopeKey ? current : { scopeKey, deviceId: initialDeviceId ?? null }
    );
    setError(null);
    if (!isVisible || !enabled || !sessionId || !employeeId ||
      (!deviceId && !isCustomerHostGuestView() && !isElectronDesktopContext())) return;
    const controller = new AbortController();
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const result = await inventoryRequests.run(
          JSON.stringify([scopeKey, getRemotePublicApiAuthHeaders()]),
          async () => {
            const requestController = new AbortController();
            const timeout = setTimeout(() => requestController.abort(), 12_000);
            try {
              if (isCustomerHostGuestView() || (!deviceId && isElectronDesktopContext())) {
                const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_DEVICES,
                  { input: { employeeId }, signal: requestController.signal });
                return { devices: result.devices, participants: [], assignment: { employeeId,
                  primaryLaptopDeviceId: result.devices.find(device => device.kind === 'laptop')?.deviceId } };
              }
              if (!deviceId) throw Error('Original desktop device required');
              return await getRuntimeAPI().requestEndpoint(
                RuntimeApiEndpoint.LIST_EMPLOYEE_STREAM_DEVICES,
                {
                  input: { sessionId, employeeId, deviceId },
                  transport: 'http',
                  signal: requestController.signal,
                }
              );
            } finally {
              clearTimeout(timeout);
            }
          }
        );
        if (controller.signal.aborted) return;
        setInventory({
          scopeKey,
          devices: result.devices,
          participants: result.participants ?? [],
          ownerEmployeeId: result.assignment?.employeeId ?? employeeId,
          primaryLaptopDeviceId: result.assignment?.primaryLaptopDeviceId,
        });
        setError(null);
      } catch {
        if (!controller.signal.aborted) setError('Assigned devices are unavailable');
      } finally {
        // Refresh metadata only, with one request in flight and no native probes.
        if (!controller.signal.aborted) refreshTimer = setTimeout(refresh, 15_000);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    };
  }, [isVisible, enabled, sessionId, employeeId, deviceId, initialDeviceId, scopeKey]);

  const primaryLaptopDeviceId = enabled && inventory.scopeKey === scopeKey ? inventory.primaryLaptopDeviceId : undefined;
  const defaultDeviceId = devices.find(device => device.deviceId === deviceId)?.deviceId ??
    devices.find(device => device.deviceId === primaryLaptopDeviceId)?.deviceId ??
    devices.find(device => device.availability !== 'offline')?.deviceId ?? devices[0]?.deviceId ?? null;
  // A normalized startup route may resolve ownership after the first render.
  // Apply its presentation intent only against this backend-admitted employee.
  const admittedLaunchDeviceId = enabled && inventory.scopeKey === scopeKey && inventory.ownerEmployeeId
    ? readDeviceViewLaunchIntent({ employeeId: inventory.ownerEmployeeId, deviceId }).registeredDeviceId
    : null;
  const selectedId = requestedSelectedId ?? admittedLaunchDeviceId ?? defaultDeviceId;
  const selected = devices.find(device => device.deviceId === selectedId) ?? null;
  return {
    devices,
    primaryLaptopDeviceId,
    selected,
    selectedId,
    setSelectedId,
    error,
    participants,
    selectedParticipant,
    ownerEmployeeId:
      enabled && inventory.scopeKey === scopeKey ? (inventory.ownerEmployeeId ?? null) : null,
    selectParticipant,
  };
}

export function AssignedStreamDeviceSelector({
  devices,
  selectedId,
  onSelect,
  error,
}: {
  devices: readonly RegisteredDeviceDescriptor[];
  selectedId: string | null | undefined;
  onSelect: (deviceId: string) => void;
  error: string | null;
}) {
  const screens = devices.filter(device => device.capabilities.includes('screen_view'));
  const selected = screens.find(device => device.deviceId === selectedId);
  const peripherals = devices.filter(device => !device.capabilities.includes('screen_view'));
  if (error) return <span role="status" className="text-xs text-amber-700">{error}</span>;
  if (devices.length === 0) return null;
  return (
    <div className="flex min-w-0 items-center gap-2">
      {screens.length > 0 ? (
        <label className="flex h-10 min-w-0 items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2.5 text-xs text-neutral-900">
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
          <select
            aria-label="Assigned device"
            className="h-4 min-w-0 max-w-40 bg-transparent text-xs leading-4 text-neutral-900 outline-none"
            title={selected?.displayName}
            value={selectedId ?? ''}
            onChange={event => onSelect(event.target.value)}
          >
            {screens.map(device => (
              <option
                className="bg-neutral-100 text-neutral-900"
                key={device.deviceId}
                value={device.deviceId}
                disabled={device.availability === 'offline'}
              >
                {device.displayName}
                {device.availability === 'offline' ? ' · Offline' : ''}
              </option>
            ))}
          </select>
          </span>
        </label>
      ) : null}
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
