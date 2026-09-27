import { useEffect } from 'react';

import { useWebChatDockStore } from '../stores/webChatDockStore';
import { usePageStore } from '../stores/pageStore';
import { navigateToRemoteScopedChatSession } from '../utils/remoteScopedNavigation';

const ATTENTION_EVENT_NAME = 'aglit:task-notification';
const MAX_EVENT_AGE_MS = 10 * 60 * 1000;
const MAX_FUTURE_CLOCK_SKEW_MS = 60 * 1000;

type AttentionKind = 'speak' | 'reply' | 'clarification' | 'approval' | 'task';

type NotificationData = {
  eventId?: unknown;
  createdAt?: unknown;
  agentId?: unknown;
  agentName?: unknown;
  sessionId?: unknown;
  taskId?: unknown;
  taskName?: unknown;
  ticketId?: unknown;
  deviceId?: unknown;
  workspaceId?: unknown;
  id?: unknown;
  taskRunId?: unknown;
  attentionKind?: unknown;
};

type AttentionNotification = {
  type?: unknown;
  title?: unknown;
  body?: unknown;
  createdAt?: unknown;
  data?: unknown;
};

const readString = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const resolveAttentionKind = (
  notificationType: string,
  data: NotificationData
): AttentionKind | null => {
  const explicitKind = readString(data.attentionKind);
  if (explicitKind === 'open_window' && notificationType === 'task_updated') return 'task';
  if (
    explicitKind === 'speak' ||
    explicitKind === 'reply' ||
    explicitKind === 'clarification' ||
    explicitKind === 'approval'
  ) {
    return explicitKind;
  }
  if (notificationType === 'session_completed') return 'reply';
  if (notificationType === 'task_clarification_required') return 'clarification';
  if (notificationType === 'tool_approval_required') return 'approval';
  if (notificationType === 'task_chat_ready' || notificationType === 'task_created') return 'task';
  return null;
};

const buildEventKey = (
  notification: AttentionNotification,
  data: NotificationData,
  occurredAt: number
): string => {
  const eventId = readString(data.eventId);
  if (eventId) {
    return [readString(data.deviceId), readString(data.workspaceId), eventId].join(':');
  }
  if (notification.type === 'task_chat_ready') {
    return [
      'task_chat_ready',
      readString(data.deviceId),
      readString(data.workspaceId),
      readString(data.taskRunId),
      readString(data.sessionId),
      String(occurredAt),
    ].join(':');
  }
  return [
    readString(notification.type),
    readString(data.sessionId),
    readString(data.id) || readString(data.taskRunId),
    readString(notification.createdAt) || String(occurredAt),
    readString(notification.title),
    readString(notification.body),
  ].join(':');
};

export function useWebChatAttentionNotifications(options: {
  enabled: boolean;
  deviceId?: string | null;
  workspaceId?: string | null;
}): void {
  useEffect(() => {
    if (!options.enabled || typeof window === 'undefined') return;

    const handleAttentionNotification = (event: Event) => {
      const notification = (event as CustomEvent<unknown>).detail as
        | AttentionNotification
        | null
        | undefined;
      if (!notification || typeof notification !== 'object') return;

      const notificationType = readString(notification.type);
      const data =
        notification.data && typeof notification.data === 'object'
          ? (notification.data as NotificationData)
          : {};
      const attentionKind = resolveAttentionKind(notificationType, data);
      if (!attentionKind) return;

      const sessionId = readString(data.sessionId);
      const agentId = readString(data.agentId);
      const deviceId = readString(data.deviceId);
      const workspaceId = readString(data.workspaceId);
      if (!sessionId || !agentId || !deviceId || !workspaceId) {
        console.warn('[WebChatAttention] Ignored notification without a chat identity', {
          notificationType,
        });
        return;
      }
      // Authenticated push/SSE delivery determines the audience. The selected
      // employee and workspace are view filters, not the owner of the user's
      // shared chat dock. Preserve the event's explicit scope when navigating.

      const receivedAt = Date.now();
      const parsedOccurredAt = Date.parse(
        readString(data.createdAt) || readString(notification.createdAt)
      );
      const occurredAt = Number.isFinite(parsedOccurredAt) ? parsedOccurredAt : receivedAt;
      if (
        occurredAt < receivedAt - MAX_EVENT_AGE_MS ||
        occurredAt > receivedAt + MAX_FUTURE_CLOCK_SKEW_MS
      ) {
        console.info('[WebChatAttention] Ignored stale notification', {
          notificationType,
          sessionId,
          occurredAt,
        });
        return;
      }

      const taskId = readString(data.taskId) || null;
      const taskName = readString(data.taskName);
      const notificationTitle = readString(notification.title);
      const outcome = useWebChatDockStore.getState().openAttentionChat(
        {
          sessionId,
          agentId,
          title: taskName || notificationTitle,
          participants: [
            {
              id: agentId,
              name: readString(data.agentName) || 'Assistant',
              imageUrl: null,
            },
          ],
          taskId,
          ticketLabel: readString(data.ticketId) || null,
          workspaceId: workspaceId || null,
          deviceId: deviceId || null,
          hasExplicitTitle: false,
          returnView: taskId ? 'tasks' : 'new-chat',
          minimized: false,
        },
        {
          eventKey: buildEventKey(notification, data, occurredAt),
          occurredAt,
        }
      );
      if (outcome === 'opened') {
        navigateToRemoteScopedChatSession(sessionId, {
          agentId,
          deviceId,
          workspaceId,
          mode: 'text',
        });
        usePageStore.getState().setCurrentView('new-chat');
      }
      console.info('[WebChatAttention] Processed notification for the chat dock', {
        notificationType,
        attentionKind,
        eventId: readString(data.eventId) || undefined,
        outcome,
        sessionId,
        deviceId,
        workspaceId,
      });
    };

    window.addEventListener(ATTENTION_EVENT_NAME, handleAttentionNotification);
    return () => window.removeEventListener(ATTENTION_EVENT_NAME, handleAttentionNotification);
  }, [options.deviceId, options.enabled, options.workspaceId]);
}
