import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import { registeredAppWindow } from './app-device-surfaces';
import { customerPhoneScope } from './customer-phone-scope';
import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { RemoteDesktopWebRtcService } from '../core/desktop/remote-desktop-webrtc-service';
import type { WebRtcInputMessage } from '../core/desktop/remote-desktop-webrtc-input-dispatch';
import { RegisteredIphoneAdapter } from '../tool/first-party-providers/iphone/tools/registered-iphone-adapter';
import { AndroidTool } from '../tool/first-party-providers/android/tools/android-tool';
import { getRegisteredDeviceFrameSize } from './registered-device-capture';
import { resolveAssignedDeviceConnection } from './registered-device-service';
import { recordRegisteredDeviceActivity } from './registered-device-availability';
import { createDeviceControlAdapter } from './device-control-events';
import { appControlInterface, phoneControlInterface } from '@aglit-ai/types/device-control';
import type { DeviceControlEvent } from '@aglit-ai/types/device-control';

// Native phone adapters accept complete gestures. Keep only the start of an
// authorized pointer sequence; never turn an orphaned release into a tap.
const pointerStarts = new Map<
  string,
  { x: number; y: number; at: number; width: number; height: number }
>();
const POINTER_SEQUENCE_TIMEOUT_MS = 30_000;

/** Called inside the existing serialized/deduplicated WebRTC input queue.
 * Re-read the signaling binding and workspace assignment at dispatch time so
 * buffered packets cannot survive deletion or switch to another native target.
 */
export async function dispatchRegisteredDeviceInput(
  employeeId: string | null | undefined,
  chatSessionId: string,
  message: WebRtcInputMessage
): Promise<boolean> {
  const session = container
    .resolve(RemoteDesktopWebRtcService)
    .getSession(message.target.webrtcSessionId);
  const target = session?.target;
  if (!message.target.registeredDeviceId && !target?.registeredDeviceId) return false;
  if (
    !employeeId ||
    !session ||
    !target?.registeredDeviceId ||
    session.employeeId !== employeeId ||
    session.chatSessionId !== chatSessionId ||
    session.streamId !== message.target.streamId ||
    target?.registeredDeviceId !== message.target.registeredDeviceId ||
    !target.attachmentOwnerKey ||
    !target.primaryLaptopDeviceId
  ) {
    throw new Error('Registered input target is no longer bound to this signaling session');
  }
  // Capture the authorized values before yielding. The persisted target may be
  // replaced or mutated while assignment lookup or native execution is pending.
  const { registeredDeviceId, attachmentOwnerKey, primaryLaptopDeviceId } = target;
  let actionCapability: 'text_input' | 'hardware_buttons' | 'pointer_input' =
    message.type === 'type' ||
    (message.type === 'key' &&
      (message.key.length === 1 || ['Enter', 'Return', 'Tab', 'Backspace'].includes(message.key)))
      ? 'text_input'
      : message.type === 'key' || message.type === 'gesture'
        ? 'hardware_buttons'
        : 'pointer_input';
  const local = await customerPhoneScope(container.resolve(FileStorageManager), employeeId, { cachedComputerDisplayName: true });
  if (!local || local.scope.attachmentOwnerKey !== attachmentOwnerKey || local.scope.primaryLaptopDeviceId !== primaryLaptopDeviceId)
    throw Error('Original phone enrollment required');
  const { registry: catalog, assignments } = local;
  const connection = resolveAssignedDeviceConnection(
    catalog,
    assignments,
    {
      employeeId,
      attachmentOwnerKey,
      primaryLaptopDeviceId,
    },
    registeredDeviceId,
    'screen_view',
    primaryLaptopDeviceId
  );
  if (connection.transport === 'desktop') return false;
  if (connection.transport === 'app') {
    actionCapability = message.type === 'type' || message.type === 'clipboard' || message.type === 'key'
      ? 'text_input' : 'pointer_input';
    const descriptor = normalizeRegisteredDeviceCatalog(catalog).devices.find(entry => entry.descriptor.deviceId === registeredDeviceId)?.descriptor;
    const control = descriptor?.controlInterface ?? appControlInterface(descriptor?.capabilities ?? []);
    if (message.type !== 'focus')
      resolveAssignedDeviceConnection(catalog, assignments, {employeeId,attachmentOwnerKey,primaryLaptopDeviceId},
        registeredDeviceId, actionCapability, primaryLaptopDeviceId);
    if (target.streamType !== 'app' || target.appId !== connection.appId ||
        message.target.streamType !== 'app' || message.target.appId !== target.appId ||
        message.target.windowId !== target.windowId || !target.windowId ||
        !control.inputs.includes(message.type) ||
        message.type === 'key' && (message.keyHoldId || message.keyHoldRenew || message.keyEvent && message.keyEvent !== 'press'))
      throw Error('Registered app input does not match its admitted control surface');
    const window = await registeredAppWindow(connection, target.windowId);
    if (String(window.id) !== target.windowId || window.ownerProcessId !== target.appProcessId)
      throw Error('Registered control window changed; reconnect before input');
    await local.scope.assertCurrent();
    if (message.type === 'focus') return true;
    // Existing scoped app dispatcher owns coordinates, native input and audit.
    // Returning false never falls back to a desktop target: streamType stays app.
    return false;
  }
  resolveAssignedDeviceConnection(
    catalog,
    assignments,
    {
      employeeId,
      attachmentOwnerKey,
      primaryLaptopDeviceId,
    },
    registeredDeviceId,
    actionCapability,
    primaryLaptopDeviceId
  );
  const dimensions = getRegisteredDeviceFrameSize(registeredDeviceId, connection);
  const pointerKey = JSON.stringify([
    employeeId,
    chatSessionId,
    message.target.webrtcSessionId,
    registeredDeviceId,
  ]);
  for (const [key, start] of pointerStarts) {
    if (Date.now() - start.at > POINTER_SEQUENCE_TIMEOUT_MS) pointerStarts.delete(key);
  }
  const execute = async (action: string, args: Record<string, unknown>) => {
    await local.scope.assertCurrent();
    // Assignment resolution may yield while a viewer switches devices. Verify
    // the persisted binding again immediately before native input.
    const current = container
      .resolve(RemoteDesktopWebRtcService)
      .getSession(message.target.webrtcSessionId);
    if (
      !current ||
      current.employeeId !== employeeId ||
      current.chatSessionId !== chatSessionId ||
      current.streamId !== message.target.streamId ||
      current.target?.registeredDeviceId !== registeredDeviceId ||
      current.target?.attachmentOwnerKey !== attachmentOwnerKey ||
      current.target?.primaryLaptopDeviceId !== primaryLaptopDeviceId
    ) {
      throw new Error('Registered input session was released before native dispatch');
    }
    const context = { id: randomUUID(), employeeId, sessionId: chatSessionId };
    if (connection.transport === 'ios_bridge') {
      const inputDebugId = 'inputDebugId' in message ? message.inputDebugId : undefined;
      const tapDebugId = action === 'tap' && !connection.simulatorRuntimeId &&
        typeof inputDebugId === 'string' && /^(?:click|mouseUp)-[a-z0-9]{1,16}-\d{1,16}$/.test(inputDebugId)
        ? inputDebugId
        : undefined;
      if (tapDebugId) {
        console.info('[registered-device-input] Dispatching iPhone tap', { registeredDeviceId, inputDebugId: tapDebugId });
      }
      await new RegisteredIphoneAdapter().executeRegisteredAction(
        action,
        {
          ...args,
          ...(tapDebugId ? { inputDebugId: tapDebugId } : {}),
          ...(dimensions
            ? { coordinateSpaceWidth: dimensions.width, coordinateSpaceHeight: dimensions.height }
            : {}),
        },
        connection,
        context
      );
    } else {
      await new AndroidTool().executeRegisteredAction(action, args, connection, context);
    }
    recordRegisteredDeviceActivity(registeredDeviceId, connection);
  };
  const platform = connection.transport === 'adb' ? 'android' : 'ios';
  const descriptor = catalog.devices.find(entry => entry.descriptor.deviceId === registeredDeviceId)?.descriptor;
  const adapter = createDeviceControlAdapter(phoneControlInterface(platform, descriptor?.capabilities ?? []),
    platform, execute, dimensions);
  const onEvent = (event: DeviceControlEvent) => adapter.onInput(event);
  switch (message.type) {
    case 'mouseDown':
      if (message.clickType === 'right') throw Error('This device does not support right-click');
      if (pointerStarts.size >= 128) pointerStarts.delete(pointerStarts.keys().next().value!);
      pointerStarts.set(pointerKey, { x: message.x, y: message.y, at: Date.now(),
        width: dimensions?.width ?? 0, height: dimensions?.height ?? 0 });
      return true;
    case 'mouseUp': {
      const start = pointerStarts.get(pointerKey);
      pointerStarts.delete(pointerKey);
      if (!start) return true;
      if (dimensions && start.width > 0 && start.height > 0 &&
          (start.width !== dimensions.width || start.height !== dimensions.height))
        throw Error('Device orientation changed during the gesture');
      await onEvent(Math.hypot(message.x - start.x, message.y - start.y) > 3
        ? { type: 'drag', fromX: start.x, fromY: start.y, toX: message.x, toY: message.y }
        : { type: 'click', x: message.x, y: message.y });
      return true;
    }
    default:
      if (message.type === 'click' || message.type === 'drag') pointerStarts.delete(pointerKey);
      await onEvent(message);
      return true;
  }
}
