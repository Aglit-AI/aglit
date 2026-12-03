import { createHash } from 'node:crypto';
import { container } from 'tsyringe';
import { buildNativeChatSessionLink } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import type { TaskReassignment } from './task-reassignment-state';

type HandoffEvent = 'requested' | 'refused' | 'overdue' | 'transferred' | 'settled' | 'returned';
const pending = new Map<string, Promise<void>>();

/** Preserve a single lifecycle event per transfer. The scheduler retries delivery
 * independently of the ownership fence; notification failure never moves a task. */
export async function notifyTaskHandoff(storage: FileStorageManager, value: TaskReassignment, event: HandoffEvent): Promise<void> {
  // Legacy receipts predate lifecycle notices: never replay their history on upgrade.
  if (!Number.isFinite(value.startedAt) || value.startedAt! <= 0) return;
  const id = createHash('sha256').update(value.ownerId + ':' + value.requestId + ':' + event).digest('hex');
  const key = storage.userDataPath + ':' + id;
  const existing = pending.get(key);
  if (existing) return existing;
  const work = (async () => {
    const previous = await storage.get<{ deliveredAt?: number; retryAt?: number }>('task-reassignment-notices', id);
    if (previous?.deliveredAt || (previous?.retryAt ?? 0) > Date.now()) return;
    const owner = await currentModelOwner(storage);
    if (owner.ownerId !== value.ownerId) return;
    // Persist a bounded retry before delivery, including across app restarts.
    await storage.put('task-reassignment-notices', id, { retryAt: Date.now() + 5 * 60_000 });
    const from = value.sourceName || value.sourceEmployeeId;
    const to = value.destinationName || value.destination.employeeId;
    const failure = event === 'refused' || event === 'overdue' || event === 'returned';
    const title = event === 'requested' ? 'Task hand-off started' : event === 'refused' ? 'Task hand-off refused'
      : event === 'overdue' ? 'Task hand-off is still pending'
      : event === 'returned' ? `${value.ticketId || value.taskId} returned to ${from}`
      : event === 'transferred' ? `${from} handed off ${value.ticketId || value.taskId} to ${to}`
      // Name who moved which task to whom; "Reassigned task settled" told the reader nothing.
      : `${from} reassigned ${value.ticketId || value.taskId} to ${to}`;
    // Reassignment admission requires the original installed task owner. Name that
    // verified actor rather than inferring a person from the signed-in account.
    const body = (`Task hand-off from ${from} to ${to}. Reason: ${value.reason}. ` +
      (event === 'refused' ? `${value.error || 'The receiver did not accept the task'}. The original task was preserved. Open the task to retry or choose another employee.`
      : event === 'overdue' ? `${value.error || 'The receiver has not confirmed after three minutes'}. The original computer will retry automatically. Open the task to inspect the transfer.`
      : event === 'returned' ? `${value.error || 'The receiver did not accept the task'}. The original computer kept the task and its chat.`
      : event === 'requested' ? 'The original computer is transferring the task and its chat.'
      : event === 'transferred' ? 'The receiver confirmed ownership of the task and its history.'
      : 'The receiver finished or cancelled the task, and the original record is settled.')).slice(0, 1900);
    const target = { employeeId: value.sourceEmployeeId, sessionId: value.sourceSessionId, deviceId: value.sourceDeviceId };
    const data = { ...target, taskId: value.taskId, eventId: 'handoff:' + id,
      createdAt: new Date().toISOString(), deepLink: buildNativeChatSessionLink(target),
      preferenceCategory: failure ? 'handoffFailures' as const : event === 'settled' ? 'handoffSettled' as const : 'taskReassigned' as const };
    const { PushNotificationService } = await import('../remote/push-notification-service');
    const push = container.resolve(PushNotificationService);
    const results = await push.sendToUser(null,
      { type: 'task_updated', title, body, actionable: false, data },
      { type: 'task_updated', title, body, ...data }, { recipientEmails: [owner.email] });
    // Suppressed push still records Updates. Transport failures remain retryable.
    if (!push.wasDeliveredInApp(results) && !results.some(result => result.success))
      throw Error('Hand-off notification delivery failed');
    await storage.put('task-reassignment-notices', id, { event, deliveredAt: Date.now() });
  })().catch(error => {
    console.warn('[TaskReassignment] Notification remains pending:', error instanceof Error ? error.message : 'unavailable');
  }).finally(() => { if (pending.get(key) === work) pending.delete(key); });
  pending.set(key, work);
  return work;
}
