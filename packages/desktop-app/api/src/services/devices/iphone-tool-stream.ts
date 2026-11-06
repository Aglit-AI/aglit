import { customerPhoneScope } from './customer-phone-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { LiveStream } from '@aglit-ai/types';
import {
  normalizeRegisteredDeviceCatalog,
  type EmployeeDeviceAssignment,
  type RegisteredDeviceDescriptor,
} from '@aglit-ai/types/device-registration';

import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { rewriteTartGuestBridgeUrl } from '../tool/first-party-providers/common/tart-guest-gateway';
import {
  resolveEmployeeDeviceInventory,
  type RegisteredDeviceScope,
} from './registered-device-service';

/** Tool authentication precedes this adapter. Match the actual native target,
 * never a claimed device ID, default workspace, or mobile application's bundle ID. */
export function selectIphoneToolStreamDevice(
  registry: unknown,
  assignments: readonly EmployeeDeviceAssignment[],
  scope: RegisteredDeviceScope,
  target: { udid: string; bridgeUrl: string }
): RegisteredDeviceDescriptor | null {
  const inventory = resolveEmployeeDeviceInventory(registry, assignments, scope);
  const catalog = normalizeRegisteredDeviceCatalog(registry);
  const normalizeUrl = (url: string) => rewriteTartGuestBridgeUrl(url.replace(/\/$/, ''));
  const matches = inventory.devices.filter(device => {
    if (
      device.platform !== 'ios' ||
      device.availability === 'offline' ||
      !device.capabilities.includes('screen_view')
    )
      return false;
    const registration = catalog.runtimeRegistrations.find(
      entry => entry.deviceId === device.deviceId
    );
    const connection = registration?.connection;
    return (
      registration?.availability !== 'offline' &&
      connection?.transport === 'ios_bridge' &&
      connection.hostDeviceId === scope.primaryLaptopDeviceId &&
      connection.udid === target.udid &&
      normalizeUrl(connection.bridgeUrl) === normalizeUrl(target.bridgeUrl)
    );
  });
  return matches.length === 1 ? matches[0] : null;
}

export function buildIphoneToolStream(
  device: RegisteredDeviceDescriptor,
  context: { employeeId: string; sessionId: string },
  framePath?: string
): LiveStream {
  const timestamp = Date.now();
  return {
    streamId: `device:${device.deviceId}`,
    registeredDeviceId: device.deviceId,
    appId: 'desktop',
    appName: device.displayName,
    appIcon: device.icon,
    desktopPlatform: device.platform,
    windowId: `device:${device.deviceId}`,
    windowName: device.displayName,
    displayName: device.displayName,
    ...context,
    type: 'desktop',
    status: 'running',
    timestamp,
    updatedAt: timestamp,
    frames: framePath ? [{ type: 'visual', path: framePath, timestamp }] : [],
  };
}

/** Register media availability only; native video is owned by the existing
 * authenticated viewer/signaling lease. No background polling or input starts here. */
export async function registerIphoneToolStream(
  target: { udid: string; bridgeUrl: string },
  context?: ToolExecutionContext,
  framePath?: string
): Promise<LiveStream | null> {
  if (
    !context?.employeeId ||
    !context.sessionId ||
    context.sessionId === 'hidden' ||
    undefined ||
    context.persistExecution === false ||
    context.abortSignal?.aborted
  )
    return null;
  try {
    const { container } = await import('tsyringe');
    const { FileStorageManager } = await import('../core/file-storage-manager');
    const { resolveWorkspaceScope } =
      await import('../tool/first-party-providers/system/tools/workspace-scope');
    const { getManagedWorkspaceDeviceAssignments } = await import('../workspace/workspace-service');
    const { managedRuntimeCatalog : registry } = await import('../core/managed-runtime-data');
    const { LiveStreamControllerService } =
      await import('../live-stream/live-stream-controller-service');
    const storage = container.resolve(FileStorageManager);
    const local = await customerPhoneScope(storage, context.employeeId);
    const scope = local ? { workspaceId: local.scope.workspaceId, workspaceIdSource: 'device' } :
      await resolveWorkspaceScope(storage, {}, context);
    if (scope.workspaceIdSource !== 'device' || !scope.workspaceId) return null;
    const primaryLaptopDeviceId = getLocalSessionDeviceId();
    const assignments = local?.assignments ?? await getManagedWorkspaceDeviceAssignments(storage, scope.workspaceId);
    const device = selectIphoneToolStreamDevice(
      local?.registry ?? registry,
      assignments,
      {
        workspaceId: scope.workspaceId,
        employeeId: context.employeeId,
        primaryLaptopDeviceId,
      },
      target
    );
    if (!device || context.abortSignal?.aborted) return null;
    const stream = buildIphoneToolStream(
      device,
      {
        employeeId: context.employeeId,
        sessionId: context.sessionId,
      },
      framePath
    );
    const controller = container.resolve(LiveStreamControllerService);
    await controller.publishEvent(context.employeeId, context.sessionId, stream);
    await controller.persistStreamSnapshot({
      employeeId: context.employeeId,
      sessionId: context.sessionId,
      streamId: stream.streamId,
      streamType: 'desktop',
      snapshot: stream,
    });
    return stream;
  } catch {
    // Stream availability must not replay or turn a successful native action into a failure.
    console.warn('[IphoneToolStream] Assigned stream registration unavailable');
    return null;
  }
}
