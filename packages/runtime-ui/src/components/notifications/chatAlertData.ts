import type { ProviderModelSettings, SessionConversation } from '@aglit-ai/types';
import { runtimeAPI } from '../../api/runtime-api';
import { notificationLocalDeviceId } from '../../api/local-device-transport';
import { getRemoteDeviceId } from '../../config/api';
import { peekRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { loadRecentConversationSummaries } from '../../stores/sessionHistoryStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';

export const alertLabels = {
  provider_error: 'Provider error',
  browser_disconnected: 'Browser disconnected',
  desktop_disconnected: 'Desktop disconnected',
};

type Target = { employeeId: string; deviceId: string; sessionId: string };
export type ChatAlert = Target & {
  key: string;
  title: string;
  name: string;
  deviceName: string;
  kind: keyof typeof alertLabels;
  expired: boolean;
  time: number;
  settings?: ProviderModelSettings;
  editable: boolean;
};

// Never present raw failure bodies (which can contain credentials) in Notifications.
function failure(chat: SessionConversation) {
  const message = [...(chat.messages ?? [])].reverse().find(m => !m.hidden || m.metadata?.providerEventType);
  const event = message?.metadata?.providerEventType;
  const tool = chat.toolExecutions?.at(-1);
  const toolTime = tool ? +new Date(tool.timestamp) : 0;
  const time = message ? +new Date(message.timestamp) : 0;
  if (message && message.role !== 'user' && time >= toolTime &&
      (event === 'provider_error' || event === 'provider_auth_expired' || event === 'provider_quota_exceeded')) {
    const expired = event === 'provider_auth_expired' ||
      /(?:token|credential|authentication|session|oauth|sign.in|subscription)s? (?:has |have |is )?expired|expired (?:access |refresh )?(?:token|credentials?|authentication)|token_expired|(?:sign.in|token|authentication|credential)[^\n]{0,48}\bexpired\b|\bexpired\b[^\n]{0,32}\btoken\b/i.test(message.content);
    return { kind: 'provider_error' as const, expired, time };
  }
  if (!tool?.isError || (message?.role === 'user' && time > toolTime)) return;
  const result = tool.result;
  const detail = typeof result === 'string' ? result : [
    result?.error, result?.message, result?.error?.message,
    ...(Array.isArray(result?.content) ? result.content.map((part: { text?: string }) => part?.text) : []),
  ].filter(value => typeof value === 'string').join(' ');
  if (!/disconnect|connection (?:was )?(?:lost|closed|reset)|not connected|no connected|unable to connect|lost connection|extension.*unavailable|session restarted/i.test(detail)) return;
  if (/^p1_browser(?:_use)?$/.test(tool.toolName)) return { kind: 'browser_disconnected' as const, expired: false, time: toolTime };
  if (/^p1_(?:computer_use|desktop)$/.test(tool.toolName)) return { kind: 'desktop_disconnected' as const, expired: false, time: toolTime };
}

export const connectionKey = (s?: ProviderModelSettings) =>
  JSON.stringify([s?.chatProvider, s?.chatModel, s?.chatEndpointId || '', s?.useModelProxy]);

export async function readAlert(target: Target, signal?: AbortSignal): Promise<ChatAlert | undefined> {
  const { sessionId, employeeId, deviceId } = target;
  const response = await runtimeAPI.instance.getChat(sessionId, employeeId,
    { includeMessages: true, messageLimit: 4, includeToolExecutions: true, toolExecutionLimit: 1, includeFullToolData: false },
    deviceId, { revalidateAuthorization: true, notificationRead: true, fresh: true, timeoutMs: 8000, signal });
  const chat = response.conversation;
  if (response.success === false || !chat || chat.id !== sessionId || chat.employeeId !== employeeId ||
      (chat.sessionContext?.deviceId && chat.sessionContext.deviceId !== deviceId)) throw Error('Could not verify chat');
  const issue = failure(chat);
  if (!issue) return;
  const context = chat.sessionContext;
  const settings = context?.providerSettings;
  const editable = !context?.nativeHistoryReadOnly && !context?.reassignmentTarget && !context?.handoffRelayDeviceId &&
    !context?.hasPendingApproval && !chat.pendingApprovals?.length && chat.pausedAction?.status !== 'pending' &&
    !useSessionStreamingStore.getState().isActive(sessionId);
  return { sessionId, employeeId, deviceId, ...issue, settings, editable,
    key: JSON.stringify([deviceId, employeeId, sessionId, issue.kind, issue.time, connectionKey(settings)]),
    deviceName: peekRemoteDeviceInventory()?.devices.find(device => device.deviceId === deviceId)?.deviceName || deviceId,
    title: chat.title || 'Untitled chat', name: chat.agentName || employeeId };
}

export async function scanAlerts(offset: number, signal: AbortSignal) {
  const page = await loadRecentConversationSummaries(20, undefined, offset);
  const alerts: ChatAlert[] = [];
  let missed = 0;
  let next = 0;
  // Bound remote reads. Only the Alerts panel opens recent chat tails.
  async function worker() {
    while (!signal.aborted && next < page.summaries.length) {
      const row = page.summaries[next++];
      const deviceId = row.sessionContext?.deviceId || getRemoteDeviceId() || notificationLocalDeviceId();
      if (!deviceId || !row.employeeId) { missed++; continue; }
      try {
        const alert = await readAlert({ deviceId, employeeId: row.employeeId, sessionId: row.id }, signal);
        if (alert) {
          if (row.status === 'active' || row.hasPendingApproval) alert.editable = false;
          alerts.push(alert);
        }
      } catch { missed++; }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return { alerts: alerts.sort((a, b) => b.time - a.time), missed, checked: page.summaries.length,
    next: page.hasMore && page.nextOffset > offset ? page.nextOffset : undefined, partial: Boolean(page.partialHistory || page.accessStatus || page.unavailableTargets?.length) };
}
