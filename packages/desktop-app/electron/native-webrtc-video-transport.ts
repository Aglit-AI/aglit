import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { IpcMainInvokeEvent } from 'electron';
import type { NativeWebRtcFrameTarget } from './native-webrtc-frame-target';

type Request = NativeWebRtcFrameTarget & {
  operation: 'start' | 'read' | 'stop';
  captureId?: string;
};

function captureTarget(payload: Request) {
  if ((payload.streamType ?? 'desktop') === 'desktop') {
    return { displayId: payload.displayId };
  }
  const match = /^(?:window:)?([1-9]\d*)(?::\d+)?$/.exec(payload.windowId ?? '');
  const windowNumber = Number(match?.[1]);
  if (!Number.isInteger(windowNumber) || windowNumber > 0xffffffff) {
    throw Error('Exact Screen Control video window required');
  }
  return { windowNumber };
}

function startCapture(executable: string, payload: Request) {
  const target = captureTarget(payload);
  const child = spawn(executable, ['--capture-connect', 'video'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.on('error', () => child.stdout.destroy());
  child.stdin.on('error', () => child.stdout.destroy());
  child.stdin.write(JSON.stringify(target) + '\n');
  return child;
}

/** Only the original Electron host and its current RTC target can read frames. */
export function createNativeWebRtcVideoTransport(resolveExecutable: () => string) {
  const captures = new Map<string, {
    sender: IpcMainInvokeEvent['sender'];
    frame: IpcMainInvokeEvent['senderFrame'];
    target: string;
    read: () => Promise<IteratorResult<Buffer>>;
    busy: boolean;
    refresh: () => void;
    close: () => void;
  }>();
  const scope = (p: Request) => JSON.stringify([
    p.sessionId, p.chatSessionId, p.employeeId, p.streamId, p.streamType ?? 'desktop',
    p.registeredDeviceId, p.primaryLaptopDeviceId, p.displayId, p.windowId, p.appId,
    p.captureSpeakerAudio === true,
  ]);
  return async (payload: Request, event: IpcMainInvokeEvent, assertAuthorized: () => void) => {
    const requestTarget = scope(payload);
    if (payload.operation === 'start') {
      assertAuthorized();
      if (captures.size >= 4) throw Error('Screen Control video capture capacity reached');
      const id = randomUUID();
      const child = startCapture(resolveExecutable(), payload);
      const reader = child.stdout[Symbol.asyncIterator]();
      let timer: ReturnType<typeof setTimeout>;
      const close = () => {
        if (!captures.delete(id)) return;
        clearTimeout(timer);
        event.sender.removeListener('destroyed', close);
        event.sender.removeListener('render-process-gone', close);
        child.stdout.destroy();
        child.kill('SIGTERM');
      };
      const refresh = () => {
        clearTimeout(timer);
        timer = setTimeout(close, 35_000);
        timer.unref();
      };
      captures.set(id, {
        sender: event.sender, frame: event.senderFrame, target: requestTarget,
        read: () => reader.next(), busy: false, refresh, close,
      });
      refresh();
      event.sender.once('destroyed', close);
      event.sender.once('render-process-gone', close);
      return { captureId: id };
    }
    const capture = payload.captureId ? captures.get(payload.captureId) : undefined;
    if (!capture || capture.sender !== event.sender || capture.frame !== event.senderFrame ||
        capture.target !== requestTarget) throw Error('Exact Screen Control video lease required');
    if (payload.operation === 'stop') {
      capture.close();
      return {};
    }
    if (payload.operation !== 'read' || capture.busy) throw Error('One Screen Control video read is allowed');
    capture.busy = true;
    try {
      assertAuthorized();
      capture.refresh();
      const result = await capture.read();
      assertAuthorized();
      if (!captures.has(payload.captureId!)) throw Error('Screen Control video lease closed');
      if (result.done) capture.close();
      return { done: result.done === true, bytes: result.value };
    } catch (error) {
      capture.close();
      throw error;
    } finally {
      capture.busy = false;
    }
  };
}
