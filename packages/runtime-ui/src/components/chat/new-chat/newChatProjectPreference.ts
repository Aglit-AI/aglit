import { createDesktopPublicApiClient } from '../../../lib/publicApiClient';
import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import type { PendingRemoteNewChatLaunch } from '../../../stores/remoteNewChatLaunchStore';
import type { getRuntimeAPI } from '../../../api/runtime-api';
import { resolveRuntimeChatConversation } from '../dialog/runtimeChatResponse';

type ProjectPreference = { employeeProjectId: string | null; overallProjectId: string | null };
const route = '/users/me/new-chat-project/:employeeId';
const preferenceKey = (account: string, employeeId?: string) =>
  `aglit:acknowledged-new-chat-project:${JSON.stringify([account, employeeId])}`;
const active = (account: string) => useWebChatDockStore.getState().accountScopeKey === account;
const pending = new Map<string, Promise<void>>();
export const newChatProjectSavedEvent = 'aglit-acknowledged-new-chat-project';

export async function readNewChatProjectPreference(account: string, employeeId: string): Promise<ProjectPreference | null> {
  await pending.get(account);
  if (!active(account)) return null;
  try {
    const preference = await createDesktopPublicApiClient().invoke(route, { employeeId }, { signal: AbortSignal.timeout(4000) });
    return active(account) ? preference : null;
  } catch {
    if (!active(account)) return null;
    try {
      return {
        employeeProjectId: localStorage.getItem(preferenceKey(account, employeeId)),
        overallProjectId: localStorage.getItem(preferenceKey(account)),
      };
    } catch { return null; }
  }
}

export async function confirmNewChatProjectUse(
  launch: PendingRemoteNewChatLaunch,
  runtime: Pick<ReturnType<typeof getRuntimeAPI>, 'getChat'>,
  sessionId = launch.sessionId
): Promise<void> {
  const { accountScopeKey: account, employeeId, projectId, clientMessageId, deviceId } = launch;
  if (!account || !employeeId || !projectId || !clientMessageId) return;
  for (const delay of [0, 350, 700, 1500, 3000, 6000, 12000, 24000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (!active(account)) return;
    try {
      const receipt = await runtime.getChat(sessionId, employeeId,
        { includeMessages: true, includeToolExecutions: false, messageLimit: 64 }, deviceId,
        { fresh: true, silentReconnect: true, timeoutMs: 4000 });
      const conversation = resolveRuntimeChatConversation(receipt);
      if (receipt.success !== false && conversation?.id === sessionId &&
          conversation.employeeId === employeeId &&
          (!deviceId || !conversation.sessionContext?.deviceId || conversation.sessionContext.deviceId === deviceId) &&
          conversation.messages?.some(message =>
            message.role === 'user' && message.metadata?.source !== 'queued_user_message' &&
            (message.clientMessageId === clientMessageId || message.metadata?.clientMessageId === clientMessageId))) {
        saveAcknowledgedNewChatProject(launch);
        return;
      }
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 401 || status === 403) return;
    }
  }
}

function saveAcknowledgedNewChatProject(launch: PendingRemoteNewChatLaunch): void {
  const { accountScopeKey: account, employeeId, projectId } = launch;
  if (!account || !employeeId || !projectId || !active(account)) return;
  const write = (pending.get(account) ?? Promise.resolve()).then(async () => {
    if (!active(account)) return;
    try {
      await createDesktopPublicApiClient().invoke('/users/me/new-chat-project/:employeeId/use', { employeeId, projectId }, { signal: AbortSignal.timeout(4000) });
      if (!active(account)) return;
      try {
        localStorage.setItem(preferenceKey(account, employeeId), projectId);
        localStorage.setItem(preferenceKey(account), projectId);
      } catch { /* The account is authoritative without browser storage. */ }
      window.dispatchEvent(new Event(newChatProjectSavedEvent));
    } catch (error) {
      console.warn('[NewChat] Could not save last used project', error);
    }
  });
  pending.set(account, write);
  void write.finally(() => { if (pending.get(account) === write) pending.delete(account); });
}
