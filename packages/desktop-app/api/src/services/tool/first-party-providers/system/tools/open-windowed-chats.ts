import type { CallToolResult, Task, ChatAttentionData } from '@aglit-ai/types';
import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';

import { FileStorageManager } from '../../../../core/file-storage-manager';
import { PushNotificationService, resolveNotificationRemoteDeviceId } from '../../../../remote/push-notification-service';
import {
  resolveLocalAttentionOwner,
  resolveCurrentNotificationSessionScope,
} from '../../../../remote/notification-session-scope';
import { SystemSettingsService } from '../../../../system-settings-service';
import { getConfiguredTaskEmployeeId } from '../../../../task/task-execution-service';
import { resolveTaskChatTarget } from '../../../../task/task-chat-target';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import type { TaskTool } from './task-tool';

/** Navigation only. TaskTool owns task access; consolidated SSE middleware owns viewer access. */
export async function openWindowedChats(
  args: Record<string, unknown>,
  context: ToolExecutionContext | undefined,
  taskTool: TaskTool
): Promise<CallToolResult> {
  const ids = args.task_ids;
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 20 ||
    !ids.every(id => typeof id === 'string' && id.trim())
  ) {
    return {
      isError: true,
      content: [{ type: 'text', text: '1–20 nonempty task_ids are required.' }],
    };
  }
  const storage = container.resolve(FileStorageManager);
  const deviceId =
    resolveNotificationRemoteDeviceId() ||
    (await container.resolve(SystemSettingsService).getSetting<string>('remoteAccessDeviceId'));
  if (!deviceId || !context?.employeeId || !context.sessionId) {
    return {
      isError: true,
      content: [
        { type: 'text', text: 'An existing caller session and registered device are required.' },
      ],
    };
  }
  const callerScope = await resolveCurrentNotificationSessionScope(storage, context.employeeId, context.sessionId);
  const owner = await resolveLocalAttentionOwner(storage, deviceId);
  const recipientEmails = callerScope.allowedNotificationRecipientEmails ?? (owner ? [owner] : []);
  if (!recipientEmails.length) {
    return {
      isError: true,
      content: [{ type: 'text', text: 'The caller has no authenticated attention audience.' }],
    };
  }
  const results: Array<{
    task_id: string;
    status: string;
    session_id?: string;
    event_id?: string;
  }> = [];
  const sessions = new Set<string>();
  const notifications = container.resolve(PushNotificationService);
  for (const taskId of new Set(ids.map(id => id.trim()))) {
    const resolved = await taskTool.execute({ action: 'get', taskId }, context);
    const task = (resolved._meta?.result as { task?: Task } | undefined)?.task;
    if (resolved.isError || !task) {
      results.push({ task_id: taskId, status: 'unavailable' });
      continue;
    }
    const target = resolveTaskChatTarget(task, deviceId, getConfiguredTaskEmployeeId(task));
    const sessionId = target?.sessionId;
    const employeeId = target?.employeeId;
    const targetAudience = sessionId && employeeId
      ? (await resolveCurrentNotificationSessionScope(storage, employeeId, sessionId)).allowedNotificationRecipientEmails ?? (owner ? [owner] : [])
      : [];
    if (
      !sessionId ||
      !employeeId ||
      target?.deviceId !== deviceId ||
      !recipientEmails.every(email => targetAudience.includes(email))
    ) {
      results.push({ task_id: taskId, status: 'no_chat' });
      continue;
    }
    const key = `${employeeId}:${sessionId}`;
    if (sessions.has(key)) {
      results.push({ task_id: taskId, status: 'duplicate', session_id: sessionId });
      continue;
    }
    const data: ChatAttentionData = {
      eventId: randomUUID(),
      createdAt: new Date().toISOString(),
      notificationType: 'task_updated',
      attentionKind: 'open_window',
      employeeId,
      sessionId,
      deviceId,
      taskId: task.id,
      taskName: task.name,
      title: task.name,
      body: 'Open existing task chat',
      ...(task.ticketId ? { ticketId: task.ticketId } : {}),
    };
    // Hidden/disconnected viewers reconnect through the existing attention journal.
    // Await persistence before reporting requested; this never sends an OS push or starts a run.
    const attention = await notifications.publishInAppAttention({
      type: 'task_updated',
      title: task.name,
      body: 'Open existing task chat',
      data: { ...data },
    }, recipientEmails);
    if (!attention) {
      results.push({ task_id: taskId, status: 'unavailable', session_id: sessionId });
      continue;
    }
    sessions.add(key);
    results.push({
      task_id: taskId,
      status: 'requested',
      session_id: sessionId,
      event_id: data.eventId,
    });
  }
  const result = {
    action: 'open_windowed_chats',
    success: results.every(item => item.status === 'requested' || item.status === 'duplicate'),
    results,
  };
  return {
    isError: !result.success,
    content: [{ type: 'text', text: JSON.stringify(result) }],
    _meta: { result },
  };
}
