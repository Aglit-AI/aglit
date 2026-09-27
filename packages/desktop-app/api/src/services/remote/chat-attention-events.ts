import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { ParticipantViewedUpdates } from '../chat/participant-viewed-updates';
import type { ChatAttentionData, PushNotificationPayload } from '@aglit-ai/types';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { PathManager } from '../../utils/path-manager';

const readString = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * Project the canonical notification into the authenticated in-app transport.
 * This is not a second notification store. The publisher must retain the returned
 * eventId/createdAt on its original record and all subsequent transport copies.
 * Notification action credentials deliberately never enter this projection.
 */
export async function publishChatAttention(
  payload: PushNotificationPayload,
  sensitivePayload: Record<string, unknown> | undefined,
  persist: (data: ChatAttentionData) => Promise<void>,
  recipientEmails: readonly string[]
): Promise<ChatAttentionData | null> {
  const source = payload.data ?? {};
  const attentionKind = payload.type === 'task_created' ? 'open_window' : source.attentionKind;
  if (
    attentionKind !== 'speak' &&
    attentionKind !== 'reply' &&
    attentionKind !== 'clarification' &&
    attentionKind !== 'approval' &&
    attentionKind !== 'open_window'
  )
    return null;
  const notificationType = payload.type;
  if (
    notificationType !== 'task_created' &&
    notificationType !== 'task_updated' &&
    notificationType !== 'session_completed' &&
    notificationType !== 'task_clarification_required' &&
    notificationType !== 'tool_approval_required'
  )
    return null;

  const agentId = readString(source.agentId);
  const sessionId = readString(source.sessionId);
  const deviceId = readString(source.deviceId);
  const workspaceId = readString(source.workspaceId);
  if (!agentId || !sessionId || !deviceId || !workspaceId) return null;

  const originalCreatedAt = readString(source.createdAt);
  const data: ChatAttentionData = {
    eventId: readString(source.eventId) || randomUUID(),
    createdAt: Number.isFinite(Date.parse(originalCreatedAt))
      ? originalCreatedAt
      : new Date().toISOString(),
    notificationType,
    attentionKind,
    agentId,
    sessionId,
    deviceId,
    workspaceId,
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
  if (image) {
    try {
      const url = new URL(image, 'https://session.invalid');
      const prefix = `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/`;
      if (url.pathname.startsWith(prefix)) data.imageAssetUri = url.pathname;
    } catch {
      /* Non-URL proof is not exposed on the remote stream. */
    }
  }

  // Persist in the existing notification delivery journal before live emission.
  // Reconnect uses this exact identity and timestamp, including ordinary chats.
  await persist(data);
  await new ParticipantViewedUpdates(container.resolve(FileStorageManager)).recordUpdate(
    { deviceId, workspaceId, agentId, sessionId },
    { id: data.eventId, occurredAt: data.createdAt }
  );

  // Avoid a module-initialization cycle through the notification service and
  // orchestrator's agent-management dependencies.
  const { broadcastSessionEventGlobally } = await import('../chat/chat-orchestrator-service');
  broadcastSessionEventGlobally(sessionId, agentId, {
    type: 'chat_attention',
    sessionId,
    data,
    timestamp: data.createdAt,
    __attentionAudience: { recipientEmails },
  });
  console.info('[ChatAttention] Published canonical notification', {
    eventId: data.eventId,
    attentionKind,
    sessionId,
    agentId,
    deviceId,
    workspaceId,
    createdAt: data.createdAt,
  });
  return data;
}

/** Read the bounded existing notification journal, not a second attention store. */
export async function readRecentChatAttention(since: number): Promise<
  Array<{
    data: ChatAttentionData;
    recipientEmails: string[];
  }>
> {
  const logPath = path.join(PathManager.getHelperLogDirectory(), 'notification-delivery.jsonl');
  const events = new Map<string, { data: ChatAttentionData; recipientEmails: string[] }>();
  for (const file of [`${logPath}.1`, logPath]) {
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const { size } = await handle.stat();
      const start = Math.max(0, size - 2 * 1024 * 1024);
      const buffer = Buffer.alloc(size - start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
      if (start > 0) lines.shift();
      for (const line of lines) {
        if (!line.trim()) continue;
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        const data = record.chatAttention as ChatAttentionData | undefined;
        if (
          record.mode !== 'in_app' ||
          !data ||
          typeof data.eventId !== 'string' ||
          typeof data.agentId !== 'string' ||
          typeof data.sessionId !== 'string' ||
          !Number.isFinite(Date.parse(data.createdAt)) ||
          Date.parse(data.createdAt) < since
        )
          continue;
        // Records before audience persistence must not become workspace-wide replay.
        if (
          !Array.isArray(record.attentionAudience?.recipientEmails) ||
          !record.attentionAudience.recipientEmails.every(
            (email: unknown) => typeof email === 'string'
          )
        )
          continue;
        events.set(data.eventId, {
          data,
          recipientEmails: record.attentionAudience.recipientEmails,
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    } finally {
      await handle?.close();
    }
  }
  return [...events.values()].sort(
    (a, b) => Date.parse(a.data.createdAt) - Date.parse(b.data.createdAt)
  );
}
