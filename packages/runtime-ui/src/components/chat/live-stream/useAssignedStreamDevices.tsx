import { p1_employeeTools } from '../../../generated/tool-client';
import { selectEmployeeDeviceInventory } from '../../aglit/employee-device-menu.model';
import type { CurrentDeviceSummary } from './CurrentDevicePill';
import { readDeviceViewLaunchIntent } from '../../../utils/deviceViewLaunchIntent';
import { useEffect, useMemo, useRef, useState } from 'react';

import { type RuntimeApi, RuntimeApiEndpoint } from '@aglit-ai/types';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { isCustomerHostGuestView } from '../../../api/customer-host-transport';
import { isPrivateNativeRuntimeView } from '../../../api/private-native-runtime';
import { isElectronDesktopContext } from '../../../config/app-execution-context';
import { getRemotePublicApiAuthHeaders } from '../../../config/api';
import { useDeviceChanges } from '../../../hooks/useDeviceChanges';
import { useTaskQueryIdentity } from '../../../hooks/useTaskQueryIdentity';
import { useDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { useParticipantDesktopSelectionStore } from '../../../stores/participantDesktopSelectionStore';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { formatDeviceTypeLine } from '../../aglit/RemoteEmployeeSelector.model';
import { RemoteRequestGate } from '../../../utils/remoteRequestGate';
import { isDeviceScopedRemoteDesktopStream } from '../remoteDesktopSessionIds';

const inventoryRequests = new RemoteRequestGate();

/** Backend-resolved device owner, independent of the conversation's agent. */
export function useDeviceDesktopEmployeeId(scope: {
  deviceId?: string | null;
}): string | null {
  const resolvedOwner = useRemoteScopeStore(state => {
    const context = state.activeContext;
    return context?.deviceId === scope.deviceId
      ? context?.resolvedEmployeeId?.trim() || null
      : null;
  });
  const registeredOwner = useRemoteBootstrapStore(state =>
    scope.deviceId
      ? state.remoteHeaderDevices.find(device => device.deviceId === scope.deviceId)?.employeeId?.trim() || null
      : null
  );
  return resolvedOwner ?? registeredOwner;
}

export function useAssignedStreamDevices(scope: {
  enabled: boolean;
  sessionId?: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
  initialDeviceId?: string | null;
}) {
  const { enabled, sessionId, deviceId, initialDeviceId } = scope;
  const desktopOwner = useDeviceDesktopEmployeeId({ deviceId });
  // Device-only sessions follow the registered desktop owner. A chat may
  // still carry the previous employee while the selected device is changing.
  const employeeId = !isPrivateNativeRuntimeView() &&
    isDeviceScopedRemoteDesktopStream({ deviceId, sessionId, streamType: 'desktop' })
    ? desktopOwner
    : scope.employeeId;
  const isVisible = useDocumentVisibility();
  // Selecting another peripheral keeps the same authorized employee inventory.
  const identity = useTaskQueryIdentity(deviceId);
  const scopeKey = JSON.stringify([identity.key, sessionId, employeeId, deviceId]);
  const refreshInventory = useRef<(() => void) | null>(null);
  useDeviceChanges('stream-devices', () => refreshInventory.current?.(), { enabled, deviceId, fallbackIntervalMs: 60_000 });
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
      // Name the captured computer, independently of the conversation's agent.
      if (device.kind !== 'laptop') return device;
      // Inventory carries the hardware name; header deviceName is an employee alias.
      if (device.displayName.trim() && device.displayName !== 'Computer') return device;
      const computer = registeredComputers.find(row => row.deviceId === device.deviceId);
      return computer ? { ...device, displayName: formatDeviceTypeLine(computer) } : device;
    });
  }, [enabled, inventory, scopeKey, registeredComputers]);
  const participants = useMemo(() => enabled && inventory.scopeKey === scopeKey
    ? inventory.participants.map(participant => {
      const computer = registeredComputers.find(row => row.deviceId === participant.deviceId);
      return { ...participant, desktopLabel: computer?.deviceName?.trim() || 'Desktop' };
    }) : [], [enabled, inventory, scopeKey, registeredComputers]);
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
      current.scopeKey === scopeKey && (!initialDeviceId || current.deviceId === initialDeviceId)
        ? current : { scopeKey, deviceId: initialDeviceId ?? null }
    );
    setError(null);
    if (!isVisible || !enabled || !sessionId || !employeeId ||
      (!deviceId && !isCustomerHostGuestView() && !isElectronDesktopContext())) return;
    const controller = new AbortController();
    let running = false;
    let pending = false;
    const refresh = async () => {
      if (running) { pending = true; return; }
      running = true;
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
              try {
                return await getRuntimeAPI().requestEndpoint(
                  RuntimeApiEndpoint.LIST_EMPLOYEE_STREAM_DEVICES,
                  {
                    input: { sessionId, employeeId, deviceId },
                    transport: 'http',
                    signal: requestController.signal,
                  }
                );
              } catch (error) {
                // A chat lookup cannot hide the employee's own saved registry.
                // The canonical tool still admits the exact employee and host;
                // stream capture/input keep their existing session checks.
                const own = await p1_employeeTools.employee(
                  { action: 'list_devices', employee_id: employeeId },
                  'Read saved devices for the selected employee',
                  { deviceId, employeeId, persistExecution: false }
                );
                if (!own.success || own.isError) throw error;
                const devices = selectEmployeeDeviceInventory(own.data, { employeeId, deviceId });
                return { devices, participants: [], assignment: { employeeId,
                  primaryLaptopDeviceId: devices.find(device =>
                    device.deviceId === deviceId && device.kind === 'laptop')?.deviceId } };
              }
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
        running = false;
        if (pending && !controller.signal.aborted) {
          pending = false;
          void refresh();
        }
      }
    };
    refreshInventory.current = refresh;
    void refresh();
    return () => {
      controller.abort();
      refreshInventory.current = null;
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
  const currentComputer = !selectedId || selectedId === deviceId
    ? registeredComputers.find(computer => computer.deviceId === deviceId) : undefined;
  const currentDevice: CurrentDeviceSummary = {
    displayName: selected?.displayName ?? (currentComputer
      ? formatDeviceTypeLine(currentComputer) : 'Current device'),
    platform: selected?.platform ?? currentComputer?.platform,
    icon: selected?.icon,
  };
  return {
    currentDevice,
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

export { AssignedStreamDeviceSelector } from './AssignedStreamDeviceSelector';
