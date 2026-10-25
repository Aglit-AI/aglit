import {registerNativeChromeFocus} from '../api/src/services/core/browser/native-chrome-focus';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { DesktopWebAuthnBridge, parseDesktopWebAuthnCommand } from './desktop-webauthn-bridge';

type StreamSession = {
  chatSessionId: string;
  streamId: string;
  offerSdp?: string;
  answerSdp?: string;
  viewerLastSeenAt?: number;
  target?: { streamType?: string; fanoutOnly?: boolean; registeredDeviceId?: string };
};

/** This local IPC is available only to the app-owned, isolated stream host renderer.
 * Remote authorization remains the existing authenticated WebRTC signaling boundary.
 * Neither a session ID nor another Electron window can acquire a credential lease.
 */
export function registerDesktopWebAuthnIpc(options: {
  ipcMain: IpcMain;
  userDataPath: string;
  isTrustedHost: (event: IpcMainInvokeEvent) => boolean;
  getSession: (id: string) => StreamSession | null;
}): (() => void) & { observeManagedExtension: () => ReturnType<DesktopWebAuthnBridge['observeManagedExtension']> } {
  const bridge = new DesktopWebAuthnBridge(options.userDataPath);
  const releaseFocus=process.platform==='win32'?registerNativeChromeFocus(tabId=>bridge.focusTab(tabId)):()=>{};
  let owner: {
    senderId: number;
    webrtcSessionId: string;
    chatSessionId: string;
    streamId: string;
    leaseId: string;
    expiresAt: number;
    removeListeners: () => void;
  } | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let disposed = false;
  const failure = (error: string) => ({ success: false, error });
  const release = async () => {
    const previous = owner;
    owner = null;
    if (previous) {
      previous.removeListeners();
      await bridge.handle({ action: 'detach', leaseId: previous.leaseId });
    }
  };
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(operation);
    tail = result.catch(() => undefined);
    return result;
  };
  const channel = 'remote-desktop:webauthn';
  options.ipcMain.removeHandler(channel);
  options.ipcMain.handle(channel, async (event, payload: unknown) => {
    if (disposed || !options.isTrustedHost(event)) return failure('Untrusted stream host');
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return failure('Invalid authentication scope');
    }
    const envelope = payload as Record<string, unknown>;
    if (Object.keys(envelope).some(key => !['webrtcSessionId', 'chatSessionId', 'streamId', 'command'].includes(key))) {
      return failure('Unknown authentication scope field');
    }
    const { webrtcSessionId, chatSessionId, streamId, command } = envelope;
    if (![webrtcSessionId, chatSessionId, streamId].every(value => typeof value === 'string' && value.length > 0 && value.length <= 512) ||
        !command || typeof command !== 'object' || Array.isArray(command)) {
      return failure('Invalid authentication scope');
    }
    const input = parseDesktopWebAuthnCommand(command);
    if (!input) {
      return failure('Invalid authentication command');
    }
    if (queued >= 8) return failure('Authentication bridge is busy');
    queued += 1;
    try {
      return await enqueue(async () => {
        if (disposed || !options.isTrustedHost(event)) return failure('Stream host has closed');
        if (owner && Date.now() >= owner.expiresAt) await release();
        const ownsLease = owner?.senderId === event.sender.id &&
          owner.webrtcSessionId === webrtcSessionId && owner.chatSessionId === chatSessionId &&
          owner.streamId === streamId && owner.leaseId === input.leaseId;
        if (owner && !ownsLease) return failure('Another viewer is using authentication');
        // A revoked/expired session must still be able to release its own bridge.
        if (input.action === 'detach') {
          if (ownsLease) await release();
          return { success: true };
        }
        const session = options.getSession(webrtcSessionId as string);
        if (!session || session.chatSessionId !== chatSessionId || session.streamId !== streamId ||
            (session.target?.streamType && session.target.streamType !== 'desktop') ||
            session.target?.registeredDeviceId ||
            session.target?.fanoutOnly || !session.offerSdp || !session.answerSdp ||
            !session.viewerLastSeenAt || Date.now() - session.viewerLastSeenAt > 30_000) {
          if (ownsLease) await release();
          return failure('An active, authorized desktop stream is required');
        }
        if (!owner && input.action !== 'attach') return failure('Authentication is not enabled');
        const result = await bridge.handle(input);
        // Attach is asynchronous. Navigation/destruction while Chrome acknowledges
        // the lease must release it before registering any renderer ownership.
        if (disposed || !options.isTrustedHost(event)) {
          await bridge.handle({ action: 'detach', leaseId: input.leaseId });
          return failure('Stream host has closed');
        }
        if (result.success && input.action === 'attach' && !owner) {
          const sender = event.sender;
          const revoke = () => { void enqueue(release); };
          sender.once('destroyed', revoke);
          sender.once('render-process-gone', revoke);
          sender.once('will-navigate', revoke);
          owner = {
            senderId: sender.id,
            webrtcSessionId: webrtcSessionId as string,
            chatSessionId: chatSessionId as string,
            streamId: streamId as string,
            leaseId: input.leaseId as string,
            expiresAt: Date.now() + 12_000,
            removeListeners: () => {
              sender.removeListener('destroyed', revoke);
              sender.removeListener('render-process-gone', revoke);
              sender.removeListener('will-navigate', revoke);
            },
          };
        }
        if (result.success && owner) owner.expiresAt = Date.now() + 12_000;
        if (!result.success && ownsLease) await release();
        return result;
      });
    } catch {
      return failure('Authentication bridge is unavailable');
    } finally {
      queued -= 1;
    }
  });
  return Object.assign(() => {
    disposed = true;releaseFocus();
    options.ipcMain.removeHandler(channel);
    owner?.removeListeners();
    owner = null;
    bridge.dispose();
  }, { observeManagedExtension: () => bridge.observeManagedExtension() });
}
