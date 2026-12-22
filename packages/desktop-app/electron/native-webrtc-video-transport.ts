import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { IpcMainInvokeEvent } from 'electron';
import type { NativeWebRtcFrameTarget } from './native-webrtc-frame-target';

type Request = NativeWebRtcFrameTarget & {
  operation: 'start' | 'read' | 'stop';
  captureId?: string;
  excludeCursor?: boolean;
};

function captureTarget(payload: Request) {
  const excludeCursor = payload.excludeCursor === true;
  if ((payload.streamType ?? 'desktop') === 'desktop') {
    return { displayId: payload.displayId, excludeCursor };
  }
  const match = /^(?:window:)?([1-9]\d*)(?::\d+)?$/.exec(payload.windowId ?? '');
  const windowNumber = Number(match?.[1]);
  if (!Number.isInteger(windowNumber) || windowNumber > 0xffffffff) {
    throw Error('Exact Screen Control video window required');
  }
  return { windowNumber, excludeCursor };
}

function startCapture(executable: string, target: ReturnType<typeof captureTarget>) {
  const child = spawn(executable, ['--capture-connect', 'video'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.on('error', () => child.stdout.destroy());
  child.stdin.on('error', () => child.stdout.destroy());
  child.stdin.write(JSON.stringify(target) + '\n');
  return child;
}

const maxPacketBytes = 16 * 1024 * 1024;
const maxReplayBytes = 24 * 1024 * 1024;

async function* capturePackets(child: ReturnType<typeof startCapture>) {
  let pending: Buffer = Buffer.alloc(0);
  for await (const data of child.stdout) {
    const chunk = data as Buffer;
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= 16) {
      const length = pending.readUInt32BE(0);
      if (length > maxPacketBytes) throw Error('Invalid Screen Control video packet size');
      const size = 16 + length;
      if (pending.length < size) break;
      yield Buffer.from(pending.subarray(0, size));
      pending = pending.subarray(size);
    }
  }
}

/** Share H.264 for one display/window. Each viewer still owns a separate IPC lease. */
function shareCapture(child: ReturnType<typeof startCapture>) {
  let next = 0;
  let keyFrame = 0;
  let config: Buffer | undefined;
  let packets: Buffer[] = [];
  let replayBytes = 0;
  let ended = false;
  let notify: () => void = () => {};
  let changed = new Promise<void>(resolve => { notify = resolve; });
  const wake = () => {
    notify();
    changed = new Promise(resolve => { notify = resolve; });
  };
  const close = () => {
    if (ended) return;
    ended = true;
    wake();
    child.stdout.destroy();
    child.kill('SIGTERM');
  };
  void (async () => {
    try {
      for await (const packet of capturePackets(child)) {
        if (ended) break;
        const kind = packet[4];
        if (kind === 1) config = packet;
        if (kind === 2 || kind === 1) {
          packets = [];
          replayBytes = 0;
          keyFrame = next;
        }
        if (kind !== 1 && (packets.length || kind === 2 || kind === 5 || kind === 6)) {
          packets.push(packet);
          next++;
          replayBytes += packet.length;
        }
        if (replayBytes > maxReplayBytes || packets.length > 180) {
          packets = [];
          replayBytes = 0;
          keyFrame = next;
        }
        wake();
      }
    } finally { close(); }
  })().catch(() => undefined);
  return {
    viewers: 0,
    close,
    get ended() { return ended; },
    wake,
    subscribe(isOpen: () => boolean) {
      let cursor = keyFrame;
      let sentConfig: Buffer | undefined;
      return async () => {
        while (isOpen()) {
          if (cursor < keyFrame) cursor = keyFrame;
          if (config && sentConfig !== config) {
            sentConfig = config;
            return {done: false, bytes: config};
          }
          const packet = packets[cursor - keyFrame];
          if (packet) {
            cursor++;
            return {done: false, bytes: packet};
          }
          if (ended) break;
          await changed;
        }
        return {done: true};
      };
    },
  };
}

/** Only the original Electron host and its current RTC target can read frames. */
export function createNativeWebRtcVideoTransport(resolveExecutable: () => string | Promise<string>, beforeCapture?: () => void) {
  const sources = new Map<string, ReturnType<typeof shareCapture>>();
  const captures = new Map<string, {
    sender: IpcMainInvokeEvent['sender'];
    frame: IpcMainInvokeEvent['senderFrame'];
    target: string;
    read: () => Promise<{done: boolean; bytes?: Buffer}>;
    busy: boolean;
    refresh: () => void;
    close: (reason: LeaseEnd) => void;
    endedBy: () => LeaseEnd | undefined;
  }>();
  type Sender = IpcMainInvokeEvent['sender'];
  /** Why a lease ended. Only 'expired' and 'owner_gone' are faults a waiting read reports. */
  type LeaseEnd = 'stopped' | 'expired' | 'owner_gone' | 'ended' | 'failed';
  const senders = new Map<Sender, { leases: Set<(reason: LeaseEnd) => void>; close: () => void }>();
  const scope = (p: Request) => JSON.stringify([
    p.sessionId, p.chatSessionId, p.employeeId, p.streamId, p.streamType ?? 'desktop',
    p.registeredDeviceId, p.primaryLaptopDeviceId, p.displayId, p.windowId, p.appId,
    p.captureSpeakerAudio === true, p.excludeCursor === true,
  ]);
  return async (payload: Request, event: IpcMainInvokeEvent, assertAuthorized: () => number | undefined) => {
    const requestTarget = scope(payload);
    if (payload.operation === 'start') {
      const ownerProcessId = assertAuthorized();
      if (captures.size >= 64) throw Error('Screen Control video viewer capacity reached');
      const target = captureTarget(payload);
      const sourceKey = JSON.stringify([target, payload.appId ?? null, ownerProcessId ?? null]);
      let source = sources.get(sourceKey);
      if (!source || source.ended) {
        const executable = await resolveExecutable();
        // Another viewer may have opened this source or lost access during verification.
        if (assertAuthorized() !== ownerProcessId) throw Error('Capture owner changed during verification');
        if (captures.size >= 64) throw Error('Screen Control video viewer capacity reached');
        source = sources.get(sourceKey);
        if (!source || source.ended) {
          if ([...sources.values()].filter(value => !value.ended).length >= 4)
            throw Error('Screen Control can run up to four video captures at once');
          // A new capture process is what macOS may ask about; viewers joining it never prompt.
          beforeCapture?.();
          source = shareCapture(startCapture(executable, target));
          sources.set(sourceKey, source);
        }
      }
      const shared = source;
      const sender = event.sender;
      let owner = senders.get(sender);
      if (!owner) {
        const leases = new Set<(reason: LeaseEnd) => void>();
        owner = { leases, close: () => { for (const release of leases) release('owner_gone'); } };
        senders.set(sender, owner);
        sender.once('destroyed', owner.close);
        sender.once('render-process-gone', owner.close);
      }
      const senderOwner = owner;
      const id = randomUUID();
      shared.viewers++;
      let timer: ReturnType<typeof setTimeout>;
      let endedBy: LeaseEnd | undefined;
      const close = (reason: LeaseEnd) => {
        if (!captures.delete(id)) return;
        endedBy = reason;
        clearTimeout(timer);
        senderOwner.leases.delete(close);
        if (senderOwner.leases.size === 0) {
          senders.delete(sender);
          sender.removeListener('destroyed', senderOwner.close);
          sender.removeListener('render-process-gone', senderOwner.close);
        }
        if (--shared.viewers === 0) {
          if (sources.get(sourceKey) === shared) sources.delete(sourceKey);
          shared.close();
        }
        shared.wake();
      };
      const refresh = () => {
        clearTimeout(timer);
        timer = setTimeout(() => close('expired'), 35_000);
        timer.unref();
      };
      captures.set(id, {
        sender: event.sender, frame: event.senderFrame, target: requestTarget,
        read: shared.subscribe(() => captures.has(id)), busy: false, refresh, close,
        endedBy: () => endedBy,
      });
      refresh();
      senderOwner.leases.add(close);
      return { captureId: id };
    }
    const capture = payload.captureId ? captures.get(payload.captureId) : undefined;
    if (!capture || capture.sender !== event.sender || capture.frame !== event.senderFrame ||
        capture.target !== requestTarget) throw Error('Exact Screen Control video lease required');
    if (payload.operation === 'stop') {
      capture.close('stopped');
      return {};
    }
    if (payload.operation !== 'read' || capture.busy) throw Error('One Screen Control video read is allowed');
    capture.busy = true;
    try {
      assertAuthorized();
      capture.refresh();
      const result = await capture.read();
      // A viewer's own stop nearly always lands while its read waits for the next packet.
      // That is the normal end of a stream: finish the read instead of reporting a capture error.
      if (capture.endedBy() === 'stopped') return { done: true };
      assertAuthorized();
      if (!captures.has(payload.captureId!))
        throw Error('Screen Control video lease closed: ' + (capture.endedBy() ?? 'unknown'));
      if (result.done) capture.close('ended');
      return result;
    } catch (error) {
      capture.close('failed');
      throw error;
    } finally {
      capture.busy = false;
    }
  };
}
