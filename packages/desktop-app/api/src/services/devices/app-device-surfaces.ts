import { createHash } from 'node:crypto';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { projectRegisteredDevice, type RegisteredDeviceConnection, type RegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import { DesktopService } from '../core/desktop-automation-service';
import { readCustomerGuestLocalOwner } from '../user/customer-guest-local-owner';
import type { Attachment, DeviceSettingsScope } from './agent-device-settings';

// Code-owned native UI adapters. Installation alone never advertises a device:
// the exact application must have a live, scoped window on the original host.
const surfaces = [{ appId: 'com.bambulab.bambu-studio', label: 'Bambu Studio (printer control)', kind: 'printer' as const }];

export async function registeredAppWindow(connection: Extract<RegisteredDeviceConnection, {transport:'app'}>, pinnedWindowId?: string) {
  if (connection.hostDeviceId !== getLocalSessionDeviceId() || readCustomerGuestLocalOwner())
    throw Error('Original native control host required');
  const desktop = container.resolve(DesktopService);
  const selected = pinnedWindowId ? await desktop.getWindowById(Number(pinnedWindowId), connection.appId) : null;
  const windows = (pinnedWindowId ? selected ? [selected] : [] : await desktop.getWindows(connection.appId)).filter(window =>
    window.appId === connection.appId && Number.isSafeInteger(window.id) && window.id > 0 &&
    Number.isSafeInteger(window.ownerProcessId) && window.ownerProcessId! > 0 &&
    window.bounds.width >= 200 && window.bounds.height >= 150);
  if (!windows.length) throw Error('Open the registered control application on its original host');
  // Pin one exact live window/PID into the signaling lease; input never picks a replacement.
  return windows[0];
}

export async function discoverAppDeviceSurfaces(scope: DeviceSettingsScope, registry: RegisteredDeviceCatalog): Promise<Attachment[]> {
  if (scope.primaryLaptopDeviceId !== getLocalSessionDeviceId() || readCustomerGuestLocalOwner()) return [];
  const found: Attachment[] = [];
  for (const surface of surfaces) {
    try {
      await scope.assertCurrent();
      const connection = {transport:'app' as const, hostDeviceId:scope.primaryLaptopDeviceId, appId:surface.appId};
      await registeredAppWindow(connection);
      const deviceId = 'device-app-' + createHash('sha256').update(connection.hostDeviceId + ':' + surface.appId).digest('hex').slice(0,24);
      const existing = registry.runtimeRegistrations.find(row => row.deviceId === deviceId);
      if (existing && JSON.stringify(existing.connection) !== JSON.stringify(connection)) continue;
      found.push({employeeId:'', agentId:scope.agentId, primaryLaptopDeviceId:scope.primaryLaptopDeviceId,
        connection, device:projectRegisteredDevice({deviceId, displayName:surface.label, kind:surface.kind,
          platform:'other', capabilities:['screen_view','pointer_input','text_input'], availability:'online'})});
    } catch {
      // A closed/unavailable control app never becomes an online printer claim.
    }
  }
  await scope.assertCurrent();
  return found;
}
