import { createHash } from 'node:crypto';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { projectRegisteredDevice, type RegisteredDeviceConnection, type RegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import { appControlInterface, parseDeviceControlInterface } from '@aglit-ai/types/device-control';
import { DesktopService } from '../core/desktop-automation-service';
import { readCustomerGuestLocalOwner } from '../user/customer-guest-local-owner';
import type { Attachment, DeviceSettingsScope } from './agent-device-settings';

function assertHost(hostDeviceId: string) {
  if (hostDeviceId !== getLocalSessionDeviceId() || readCustomerGuestLocalOwner())
    throw Error('Original native control host required');
}
const usableWindow = (window: {id:number;appId?:string;ownerProcessId?:number;bounds:{width:number;height:number}}) =>
  Boolean(window.appId && Number.isSafeInteger(window.id) && window.id > 0 &&
    Number.isSafeInteger(window.ownerProcessId) && window.ownerProcessId! > 0 &&
    window.bounds.width >= 200 && window.bounds.height >= 150);

export async function registeredAppWindow(connection: Extract<RegisteredDeviceConnection, {transport:'app'}>, pinnedWindowId?: string) {
  assertHost(connection.hostDeviceId);
  if (connection.windowId && pinnedWindowId && connection.windowId !== pinnedWindowId)
    throw Error('Registered control window changed; reconnect before input');
  const windowId = connection.windowId ?? pinnedWindowId;
  const desktop = container.resolve(DesktopService);
  // The unfiltered native inventory provides app/PID ownership. Direct window
  // lookup can omit those fields or fill them from a caller hint; neither is admission.
  const windows = (await desktop.getWindows()).filter(window =>
    window.appId === connection.appId && (!windowId || String(window.id) === windowId) && usableWindow(window));
  if (!windows.length) throw Error('Open the registered control window on its original host and register it again if it changed');
  return windows[0];
}

/** Inventory only; selecting a window never authenticates a user or mutates a device. */
export async function listDeviceInterfaces(scope: DeviceSettingsScope) {
  await scope.assertCurrent(); assertHost(scope.primaryLaptopDeviceId);
  const windows = (await container.resolve(DesktopService).getWindows()).filter(usableWindow).slice(0,80);
  await scope.assertCurrent(); assertHost(scope.primaryLaptopDeviceId);
  return windows.map(window => ({app_id:window.appId, window_id:String(window.id),
    display_name:([window.ownerName,window.title].filter(Boolean).join(' — ') || window.appId).slice(0,200),
    control_interface:appControlInterface(['screen_view','pointer_input','text_input'])}));
}

/** Metadata selects an exact existing native surface. No arbitrary endpoint fetching or new protocol. */
export async function prepareAppDevice(scope: DeviceSettingsScope, input: Record<string,unknown>): Promise<Attachment> {
  await scope.assertCurrent(); assertHost(scope.primaryLaptopDeviceId);
  if (typeof input.device_key !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(input.device_key) ||
      typeof input.display_name !== 'string' || !input.display_name.trim() || input.display_name.length > 120 ||
      !['printer','peripheral'].includes(String(input.kind)) || typeof input.app_id !== 'string' ||
      !input.app_id.trim() || input.app_id.length > 1024 || /[\x00-\x1f]/.test(input.app_id) ||
      typeof input.window_id !== 'string' || !/^[1-9][0-9]{0,15}$/.test(input.window_id))
    throw Error('Invalid device registration');
  const controlInterface = parseDeviceControlInterface(input.control_interface);
  const supported = appControlInterface(['screen_view','pointer_input','text_input']).inputs;
  if (controlInterface.inputs.some(input => !supported.includes(input)))
    throw Error('This control window does not implement the declared input');
  const connection = {transport:'app' as const,hostDeviceId:scope.primaryLaptopDeviceId,
    appId:input.app_id,windowId:input.window_id};
  await registeredAppWindow(connection); await scope.assertCurrent();
  const capabilities: ('screen_view'|'pointer_input'|'text_input')[] = ['screen_view'];
  if (controlInterface.inputs.some(input => ['move','mouseDown','mouseUp','mouseDrag','click','drag','scroll'].includes(input))) capabilities.push('pointer_input');
  if (controlInterface.inputs.some(input => ['type','key','clipboard'].includes(input))) capabilities.push('text_input');
  const deviceId = 'device-app-' + createHash('sha256').update(connection.hostDeviceId + ':' + input.device_key).digest('hex').slice(0,24);
  return {employeeId:'',agentId:scope.agentId,primaryLaptopDeviceId:scope.primaryLaptopDeviceId,connection,
    device:projectRegisteredDevice({deviceId,displayName:input.display_name.trim(),kind:input.kind,
      platform:'other',capabilities,controlInterface})};
}

export async function discoverAppDeviceSurfaces(scope: DeviceSettingsScope, registry: RegisteredDeviceCatalog): Promise<Attachment[]> {
  if (scope.primaryLaptopDeviceId !== getLocalSessionDeviceId() || readCustomerGuestLocalOwner()) return [];
  const found: Attachment[] = [];
  for (const runtime of registry.runtimeRegistrations) {
    if (runtime.connection.transport !== 'app' || runtime.connection.hostDeviceId !== scope.primaryLaptopDeviceId) continue;
    const device = registry.devices.find(entry => entry.descriptor.deviceId === runtime.deviceId &&
      entry.workspaceIds.includes(scope.workspaceId))?.descriptor;
    if (!device) continue;
    try {
      await scope.assertCurrent(); await registeredAppWindow(runtime.connection);
      found.push({employeeId:'',agentId:scope.agentId,primaryLaptopDeviceId:scope.primaryLaptopDeviceId,
        connection:runtime.connection,device:{...projectRegisteredDevice(device),availability:'online'}});
    } catch { /* Closed control windows remain registered and visibly offline. */ }
  }
  await scope.assertCurrent(); return found;
}
