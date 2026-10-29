import { customerPhoneScope } from './customer-phone-scope';
import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import { managedRuntimeCatalog as registry } from '../core/managed-runtime-data';
import { FileStorageManager } from '../core/file-storage-manager';
import { RemoteDesktopWebRtcService } from '../core/desktop/remote-desktop-webrtc-service';
import type { WebRtcInputMessage } from '../core/desktop/remote-desktop-webrtc-input-dispatch';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { IphoneTool } from '../tool/first-party-providers/iphone/tools/iphone-tool';
import { AndroidTool } from '../tool/first-party-providers/android/tools/android-tool';
import { getRegisteredDeviceFrameSize } from './registered-device-capture';
import { resolveAssignedDeviceConnection } from './registered-device-service';
import { recordRegisteredDeviceActivity } from './registered-device-availability';
import { assertAgentPhoneAccess } from './agent-phone-access';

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
  agentId: string | null | undefined,
  chatSessionId: string,
  message: WebRtcInputMessage
): Promise<boolean> {
  const session = container
    .resolve(RemoteDesktopWebRtcService)
    .getSession(message.target.webrtcSessionId);
  const target = session?.target;
  if (!message.target.registeredDeviceId && !target?.registeredDeviceId) return false;
  if (
    !agentId ||
    !session ||
    !target?.registeredDeviceId ||
    session.agentId !== agentId ||
    session.chatSessionId !== chatSessionId ||
    session.streamId !== message.target.streamId ||
    target?.registeredDeviceId !== message.target.registeredDeviceId ||
    !target.workspaceId ||
    !target.primaryLaptopDeviceId
  ) {
    throw new Error('Registered input target is no longer bound to this signaling session');
  }
  // Capture the authorized values before yielding. The persisted target may be
  // replaced or mutated while assignment lookup or native execution is pending.
  const { registeredDeviceId, workspaceId, primaryLaptopDeviceId } = target;
  const storage = container.resolve(FileStorageManager);
  const scope = { agentId, workspaceId, primaryLaptopDeviceId };
  const actionCapability =
    message.type === 'type' ||
    (message.type === 'key' &&
      (message.key.length === 1 || ['Enter', 'Return', 'Tab', 'Backspace'].includes(message.key)))
      ? 'text_input'
      : message.type === 'key' || message.type === 'gesture'
        ? 'hardware_buttons'
        : 'pointer_input';
  const local = await customerPhoneScope(container.resolve(FileStorageManager), agentId);
  if (local && (local.scope.workspaceId !== workspaceId || local.scope.primaryLaptopDeviceId !== primaryLaptopDeviceId))
    throw Error('Original phone enrollment required');
  const catalog = local?.registry ?? registry;
  const assignments = local?.assignments ?? await getManagedWorkspaceDeviceAssignments(
    container.resolve(FileStorageManager), workspaceId);
  const connection = resolveAssignedDeviceConnection(
    catalog,
    assignments,
    {
      agentId,
      workspaceId,
      primaryLaptopDeviceId,
    },
    registeredDeviceId,
    'screen_view',
    primaryLaptopDeviceId
  );
  if (connection.transport === 'desktop') return false;
  const accessRevision = await assertAgentPhoneAccess(storage, scope);
  resolveAssignedDeviceConnection(
    catalog,
    assignments,
    {
      agentId,
      workspaceId,
      primaryLaptopDeviceId,
    },
    registeredDeviceId,
    actionCapability,
    primaryLaptopDeviceId
  );
  const dimensions = getRegisteredDeviceFrameSize(registeredDeviceId, connection);
  const pointerKey = JSON.stringify([
    agentId,
    chatSessionId,
    message.target.webrtcSessionId,
    registeredDeviceId,
  ]);
  for (const [key, start] of pointerStarts) {
    if (Date.now() - start.at > POINTER_SEQUENCE_TIMEOUT_MS) pointerStarts.delete(key);
  }
  const execute = async (action: string, args: Record<string, unknown>) => {
    await assertAgentPhoneAccess(storage, scope, accessRevision);
    // Assignment resolution may yield while a viewer switches devices. Verify
    // the persisted binding again immediately before native input.
    const current = container
      .resolve(RemoteDesktopWebRtcService)
      .getSession(message.target.webrtcSessionId);
    if (
      !current ||
      current.agentId !== agentId ||
      current.chatSessionId !== chatSessionId ||
      current.streamId !== message.target.streamId ||
      current.target?.registeredDeviceId !== registeredDeviceId ||
      current.target?.workspaceId !== workspaceId ||
      current.target?.primaryLaptopDeviceId !== primaryLaptopDeviceId
    ) {
      throw new Error('Registered input session was released before native dispatch');
    }
    const context = { id: randomUUID(), agentId, sessionId: chatSessionId };
    if (connection.transport === 'ios_bridge') {
      await new IphoneTool().executeRegisteredAction(
        action,
        {
          ...args,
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
  const geometry = dimensions ?? { width: 0, height: 0 };
  switch (message.type) {
    case 'focus':
    case 'move':
    case 'mouseDrag':
      return true;
    case 'mouseDown':
      if (message.clickType === 'right') throw new Error('This phone does not support right-click');
      if (pointerStarts.size >= 128) pointerStarts.delete(pointerStarts.keys().next().value!);
      pointerStarts.set(pointerKey, { x: message.x, y: message.y, at: Date.now(), ...geometry });
      return true;
    case 'click':
      pointerStarts.delete(pointerKey);
      if (message.clickType === 'right') throw new Error('This phone does not support right-click');
      await execute('tap', { x: message.x, y: message.y });
      if (message.clickType === 'double') await execute('tap', { x: message.x, y: message.y });
      return true;
    case 'mouseUp': {
      const start = pointerStarts.get(pointerKey);
      pointerStarts.delete(pointerKey);
      if (!start) return true;
      if (
        start.width > 0 &&
        start.height > 0 &&
        geometry.width > 0 &&
        geometry.height > 0 &&
        (start.width !== geometry.width || start.height !== geometry.height)
      ) {
        throw new Error('Phone orientation changed during the gesture');
      }
      if (Math.hypot(message.x - start.x, message.y - start.y) > 3) {
        await execute('swipe', {
          startX: start.x,
          startY: start.y,
          endX: message.x,
          endY: message.y,
        });
      } else {
        await execute('tap', { x: message.x, y: message.y });
      }
      return true;
    }
    case 'drag':
      pointerStarts.delete(pointerKey);
      await execute('swipe', {
        startX: message.fromX,
        startY: message.fromY,
        endX: message.toX,
        endY: message.toY,
      });
      return true;
    case 'scroll': {
      if (typeof message.x !== 'number' || typeof message.y !== 'number') {
        throw new Error('Phone scrolling requires an explicit position within its captured frame');
      }
      const clamp = (value: number, maximum: number) =>
        maximum > 0 ? Math.max(0, Math.min(maximum - 1, value)) : value;
      await execute('swipe', {
        startX: message.x,
        startY: message.y,
        endX: clamp(message.x - (message.deltaX ?? 0), geometry.width),
        endY: clamp(message.y - (message.deltaY ?? 0), geometry.height),
      });
      return true;
    }
    case 'type':
      await execute('type', { text: message.text });
      return true;
    case 'gesture':
      if (message.gestureType !== 'show_desktop') throw new Error('Unsupported phone gesture');
      await execute('press', { button: 'home' });
      return true;
    case 'key': {
      if (message.keyEvent === 'up') return true;
      if (Object.values(message.modifiers ?? {}).some(Boolean)) {
        throw new Error('This registered phone does not support that modifier chord');
      }
      const key = message.key.toLowerCase().replace(/_/g, '-');
      const compactKey = key.replace(/-/g, '');
      if (key === 'home' || key === 'escape') {
        await execute('press', {
          button: key === 'escape' && connection.transport === 'adb' ? 'back' : 'home',
        });
      } else if (compactKey === 'lock' || compactKey === 'power') {
        await execute('press', { button: connection.transport === 'adb' ? 'power' : 'lock' });
      } else if (compactKey === 'volumeup') {
        await execute('press', { button: 'volume-up' });
      } else if (compactKey === 'volumedown') {
        await execute('press', { button: 'volume-down' });
      } else if (key === 'enter' || key === 'return') {
        await execute('type', { text: '\n' });
      } else if (key === 'backspace') {
        await execute(
          connection.transport === 'adb' ? 'press' : 'type',
          connection.transport === 'adb' ? { button: '67' } : { text: '\uE003' }
        );
      } else if (key === 'tab' || message.key.length === 1) {
        await execute('type', { text: key === 'tab' ? '\t' : message.key });
      } else {
        throw new Error('Unsupported registered phone key');
      }
      return true;
    }
    default:
      throw new Error('The registered device does not support this input action');
  }
}
