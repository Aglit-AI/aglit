import { container } from 'tsyringe';
import type { LiveStream } from '@aglit-ai/types';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import type { ToolExecutionContext } from '../tool/tool-provider-types';

/** The caller must already have admitted and exercised this exact registration. */
export async function publishRegisteredDeviceToolStream(
  device: RegisteredDeviceDescriptor,
  context: ToolExecutionContext,
  framePath?: string
): Promise<string | undefined> {
  const { employeeId, sessionId } = context;
  if (!employeeId || !sessionId || sessionId === 'hidden' || ('hiddenFromConversation' in context && context.hiddenFromConversation) ||
      context.persistExecution === false || context.abortSignal?.aborted) return;

  const streamId = `device:${device.deviceId}`;
  const timestamp = Date.now();
  const snapshot: LiveStream = {
    streamId,
    employeeId,
    sessionId,
    registeredDeviceId: device.deviceId,
    appId: 'desktop',
    appName: device.displayName,
    appIcon: device.icon,
    desktopPlatform: device.platform,
    windowId: streamId,
    windowName: device.displayName,
    displayName: device.displayName,
    type: 'desktop',
    status: 'running',
    timestamp,
    frames: framePath ? [{ type: 'visual', path: framePath, timestamp }] : undefined,
  };
  const controller = container.resolve(LiveStreamControllerService);
  try {
    await controller.persistStreamSnapshot({ employeeId, sessionId, streamId, streamType: 'desktop', snapshot });
    await controller.publishEvent(employeeId, sessionId, snapshot);
    return streamId;
  } catch {
    // Stream delivery can recover separately. Never replay device input.
    console.warn('[RegisteredDeviceToolStream] Failed to publish the admitted device stream.');
  }
}
