import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { ParticipantViewedUpdates } from '../chat/participant-viewed-updates';
import type { ChatAttentionData, PushNotificationPayload } from '@aglit-ai/types';
import { randomUUID } from 'node:crypto';
import { notificationProofAssetUri } from './notification-presentation-journal';

const readString = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * Broadcast a live chat attention event after recording its viewed revision.
 * Notification action credentials stay outside the projection.
 */
export async function publishChatAttention(
  payload: PushNotificationPayload,
  sensitivePayload: Record<string, unknown> | undefined,
  recipientEmails: readonly string[]
): Promise<ChatAttentionData | null> {
  const source = payload.data ?? {};
  // A finished step belongs to its existing task. Project it into the shared
  // task-update stream without changing the native todo category or actions.
  const todo = payload.type === 'todo_completed';
  if (todo && !recipientEmails.length) return null;
  const attentionKind = todo || payload.type === 'task_created' ? 'open_window' : source.attentionKind;
  if (
    attentionKind !== 'speak' &&
    attentionKind !== 'reply' &&
    attentionKind !== 'clarification' &&
    attentionKind !== 'approval' &&
    attentionKind !== 'open_window'
  )
    return null;
  const notificationType = todo ? 'task_updated' : payload.type;
  if (
    notificationType !== 'task_created' &&
    notificationType !== 'task_updated' &&
    notificationType !== 'session_completed' &&
    notificationType !== 'task_clarification_required' &&
    notificationType !== 'tool_approval_required'
  )
    return null;

  const employeeId = readString(source.employeeId);
  const sessionId = readString(source.sessionId);
  const deviceId = readString(source.deviceId);
  if (!employeeId || !sessionId || !deviceId) return null;

  const originalCreatedAt = readString(source.createdAt);
  const data: ChatAttentionData = {
    eventId: readString(source.eventId) || randomUUID(),
    createdAt: Number.isFinite(Date.parse(originalCreatedAt))
      ? originalCreatedAt
      : new Date().toISOString(),
    notificationType,
    attentionKind,
    employeeId,
    sessionId,
    deviceId,
    title: readString(sensitivePayload?.title) || payload.title,
    body: readString(sensitivePayload?.body) || payload.body,
  };
  for (const key of ['agentName', 'taskId', 'taskName', 'ticketId', 'taskRunId', 'id'] as const) {
    const value = readString(source[key]);
    if (value) data[key] = value;
  }

  // Keep proof in its original session scope; signed action/asset URLs must not
  // leak through this projection. The normal authenticated asset route serves it.
  const image =
    readString(sensitivePayload?.proofImageUrl) ||
    readString(sensitivePayload?.imageUrl) ||
    readString(payload.imageUrl);
  const imageAssetUri = notificationProofAssetUri(image, { employeeId, sessionId });
  if (imageAssetUri) data.imageAssetUri = imageAssetUri;

  // On reopen, the authorized chat reads its viewed receipt from the device.
  await new ParticipantViewedUpdates(container.resolve(FileStorageManager)).recordUpdate(
    { deviceId, employeeId, sessionId },
    { id: data.eventId, occurredAt: data.createdAt }
  );

  // Avoid a module-initialization cycle through the notification service and
  // orchestrator's agent-management dependencies.
  const { broadcastSessionEventGlobally } = await import('../chat/chat-orchestrator-service');
  broadcastSessionEventGlobally(sessionId, employeeId, {
    type: 'chat_attention',
    sessionId,
    data,
    timestamp: data.createdAt,
    __attentionAudience: { recipientEmails },
  });
  return data;
}
