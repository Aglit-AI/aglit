import { randomUUID } from 'crypto';
import type { IpcMain, WebContents, WebFrameMain } from 'electron';
import { matchRoute } from '@aglit-ai/types';
import type { NativeChatReadScope, NativeChatReadReceipt } from '../shared/native/native-chat-read';

/** Only the original local product main frame can obtain local presentation receipts. */
export function registerNativeChatReads(options: {
  ipcMain: IpcMain;
  ownsFrame: (contents: WebContents, frame: WebFrameMain) => boolean;
  routingEpoch: () => number | null;
  admitRead: () => Promise<void>;
  subscribeRouting: (listener: () => void) => () => void;
  deviceId: () => Promise<string>;
  read: (path: string) => Promise<unknown>;
}): void {
  const senders = new Map<WebContents, { namespace: string; epoch: number }>();
  const invalidate = (contents: WebContents) => {
    const scope = senders.get(contents);
    if (!scope) return;
    scope.epoch++;
    if (!contents.isDestroyed()) contents.send('native-chat-read:invalidated');
  };
  const snapshot = (contents: WebContents, frame: WebFrameMain): NativeChatReadScope | null => {
    if (!options.ownsFrame(contents, frame)) return null;
    const routing = options.routingEpoch();
    if (routing === null) return null;
    let scope = senders.get(contents);
    if (!scope) {
      // New process/profile and each owned renderer get independent opaque namespaces.
      scope = { namespace: randomUUID(), epoch: 0 };
      senders.set(contents, scope);
      contents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
        if (isMainFrame) invalidate(contents);
      });
      contents.once('destroyed', () => senders.delete(contents));
    }
    return { kind: 'native-local', namespace: scope.namespace, epoch: scope.epoch + routing };
  };
  options.subscribeRouting(() => { for (const contents of senders.keys()) invalidate(contents); });
  options.ipcMain.on('native-chat-read:scope', event => {
    event.returnValue = event.senderFrame ? snapshot(event.sender, event.senderFrame) : null;
  });
  options.ipcMain.handle('native-chat-read:read', async (event, request: unknown) => {
    const frame = event.senderFrame;
    if (!frame || !options.ownsFrame(event.sender, frame)) throw new Error('Local chat continuity is unavailable for this frame or transport.');
    if (!request || typeof request !== 'object' || Array.isArray(request) ||
        Object.keys(request).length !== 1 || typeof (request as { path?: unknown }).path !== 'string')
      throw new Error('Invalid local chat read request.');
    const path = (request as { path: string }).path;
    const target = new URL(path, 'http://aglit.invalid');
    const allowed = new Set(['employeeId', 'deviceId', 'includeMessages', 'includeToolExecutions', 'includeFullToolData', 'compactHistory', 'messageLimit', 'messageOffset', 'messageCursor', 'historyHandoffId', 'toolExecutionLimit', 'toolExecutionOffset']);
    if (!path.startsWith('/') || path.length > 8192 || target.origin !== 'http://aglit.invalid' || target.hash ||
        matchRoute('GET', target.pathname)?.operationId !== 'getChat' ||
        [...target.searchParams.keys()].some(key => !allowed.has(key) || target.searchParams.getAll(key).length !== 1))
      throw new Error('Invalid local chat read route.');
    const sessionId = decodeURIComponent(target.pathname.slice('/chats/'.length));
    if (!sessionId || sessionId.includes('/')) throw new Error('Invalid local chat identity.');
    await options.admitRead();
    const before = snapshot(event.sender, frame);
    if (!before) throw new Error('Local chat continuity is unavailable for this frame or transport.');
    const deviceId = await options.deviceId();
    const requestedDevice = target.searchParams.get('deviceId');
    const admitted = frame ? snapshot(event.sender, frame) : null;
    if (!deviceId || (requestedDevice && requestedDevice !== deviceId) || !admitted ||
        admitted.namespace !== before.namespace || admitted.epoch !== before.epoch)
      throw new Error('Local chat routing identity changed or does not match this device.');
    // Execute the same normal IPC route; the receipt grants no route access.
    const data = await options.read(path);
    const resolvedDevice = await options.deviceId();
    await options.admitRead();
    const after = frame ? snapshot(event.sender, frame) : null;
    if (resolvedDevice !== deviceId || !after || after.namespace !== before.namespace || after.epoch !== before.epoch)
      throw new Error('Local chat transport changed during the read.');
    const response = data as { success?: boolean; conversation?: { id?: string; employeeId?: string; sessionContext?: { deviceId?: string } } } | null;
    const chat = response?.conversation;
    const agent = target.searchParams.get('employeeId');
    let receipt: NativeChatReadReceipt | null = null;
    if (response?.success !== false && chat?.id === sessionId && chat.employeeId &&
        (!agent || chat.employeeId === agent) &&
        (!chat.sessionContext?.deviceId || chat.sessionContext.deviceId === deviceId)) {
      receipt = { ...after, sessionId, employeeId: chat.employeeId, deviceId };
    }
    return { data: receipt && response && chat
      ? { ...response, conversation: { ...chat, sessionContext: { ...chat.sessionContext, deviceId } } }
      : data, receipt };
  });
}
