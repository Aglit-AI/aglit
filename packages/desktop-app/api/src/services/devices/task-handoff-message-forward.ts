import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readFirstSessionTimelineMatches } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readSessionConfig } from '../chat/chat-history-service';
import { PendingUserMessageService } from '../chat/pending-user-message-service';
import type { FollowUpIntent } from '../chat/follow-up-dispatcher';
import { privateAccountDeviceChannel } from '../remote/private-account-device-channel';
import { requestPrivateDevice } from '../provider/remote-model-connection-client';
import { readCompletedSessionHandoff } from './task-reassignment-state';
import { chainDevices, sessionConfig } from './task-handoff-chat-read';

/**
 * Messages sent during a hand-off. The source chat holds a typed message in its durable
 * mailbox while the hand-off is pending, staged or committed. Once it completes, the
 * source forwards the message to the receiving chat over the signed team-computer
 * channel; if the hand-off is abandoned or returned, the source chat runs it itself.
 */

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;
const MESSAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/;
type Author = { kind: string; id: string; displayName: string; email?: string };
const failure = (status: number, code: string, error: string) => ({ status, body: { success: false, code, error } });

function readAuthor(value: unknown): Author | undefined {
  const author = value as Partial<Author> | null;
  if (!author || typeof author.kind !== 'string' || typeof author.id !== 'string' ||
      typeof author.displayName !== 'string') return undefined;
  return {
    kind: author.kind.slice(0, 64), id: author.id.slice(0, 256), displayName: author.displayName.slice(0, 256),
    ...(typeof author.email === 'string' ? { email: author.email.slice(0, 320) } : {}),
  };
}

/** Why a held message did or did not move; recorded in the chat's routing log. */
export type HandoffForwardOutcome = 'forwarded' | 'not_task' | 'invalid_message_id' | 'handoff_not_completed' |
  'not_pending' | 'entry_missing' | 'refused' | 'unreachable';

/** Source side. `forwarded` once the receiving computer accepted the held message. */
export async function forwardHeldHandoffMessage(storage: FileStorageManager, intent: FollowUpIntent): Promise<HandoffForwardOutcome> {
  const taskId = (readSessionConfig(intent.sessionPath) as { taskId?: unknown } | null)?.taskId;
  if (typeof taskId !== 'string') return 'not_task';
  if (!MESSAGE_ID.test(intent.messageId)) return 'invalid_message_id';
  const handoff = readCompletedSessionHandoff(storage.userDataPath, taskId, {
    deviceId: getLocalSessionDeviceId(), employeeId: intent.employeeId, sessionId: intent.sessionId,
  });
  if (!handoff) return 'handoff_not_completed';
  const destination = handoff.destination;
  // The same pinned identity the transfer itself used to reach the receiving computer.
  const endpoint = { device_id: destination.deviceId, identity_fingerprint: handoff.fingerprint };
  const mailbox = container.resolve(PendingUserMessageService);
  if (!mailbox.hasPending(intent.sessionId, intent.messageId)) return 'not_pending';
  // Native-input chats keep typed messages in their native queue, which a plain consume
  // skips. Read it in place and acknowledge only after the receiving computer accepts.
  const native = mailbox.usesNativeUserInput(intent.sessionId);
  let entry = native
    ? mailbox.peekNativeUserEntries(intent.sessionId).find(value => value.idempotencyKey === intent.messageId)
    : undefined;
  if (!native) {
    const entries = mailbox.consumeAllEntries(intent.sessionId);
    entry = entries.find(value => value.idempotencyKey === intent.messageId);
    const others = entries.filter(value => value !== entry);
    if (others.length) mailbox.restoreEntries(intent.sessionId, others);
  }
  if (!entry) return 'entry_missing';
  const logged = readFirstSessionTimelineMatches(intent.sessionPath, {
    limit: 1,
    roles: ['user'],
    predicate: value => (value.metadata as Record<string, unknown> | undefined)?.clientMessageId === intent.messageId,
  })[0];
  const author = readAuthor((logged?.metadata as Record<string, unknown> | undefined)?.author);
  const displayMessage = (entry.displayMessage ?? entry.message).slice(0, 262144);
  let delivered = false;
  let failure: HandoffForwardOutcome = 'refused';
  try {
    const response = await requestPrivateDevice(privateAccountDeviceChannel(storage, endpoint), 'exchangeTaskReassignment', {
      version: 1, operation: 'deliver_message', request_id: randomUUID(), task_id: taskId,
      employee_id: destination.employeeId, session_id: destination.sessionId, source_session_id: intent.sessionId,
      message_id: intent.messageId, message: entry.message.slice(0, 262144), display_message: displayMessage,
      ...(author ? { author } : {}),
    }, AbortSignal.timeout(45_000));
    const result = await response.json().catch(() => null) as { status?: unknown; code?: unknown } | null;
    delivered = response.ok && result?.status === 'delivered';
    if (!delivered) console.warn('[HandoffMessage] Receiving computer refused the held message', {
      destinationDeviceId: destination.deviceId, status: response.status, code: result?.code,
    });
  } catch (error) {
    failure = 'unreachable';
    console.warn('[HandoffMessage] Receiving computer unreachable; the message stays held', {
      destinationDeviceId: destination.deviceId, error: error instanceof Error ? error.message : String(error),
    });
  }
  if (!delivered) {
    if (!native) mailbox.restoreEntries(intent.sessionId, [entry]);
    return failure;
  }
  if (native) mailbox.acknowledgeNativeUserEntry(intent.sessionId, intent.messageId, entry.message);
  console.info('[HandoffMessage] Forwarded held message', {
    sessionId: intent.sessionId, messageId: intent.messageId, destinationDeviceId: destination.deviceId,
    destinationSessionId: destination.sessionId,
  });
  return 'forwarded';
}

/** A hand-off settled: messages held in its source chat move now, not at the next restart sweep. */
export function wakeHeldHandoffMessages(sourceSessionId: string) {
  void import('../chat/follow-up-dispatch-runtime')
    .then(({ reconcilePendingFollowUps }) => reconcilePendingFollowUps(sourceSessionId))
    .catch(error => console.warn('[HandoffMessage] Held messages will move on the next retry', error));
}

/** Destination side of `deliver_message`, after the signer is verified as an enrolled team computer. */
export async function receiveHandoffMessage(storage: FileStorageManager, body: Record<string, unknown>,
  requesterDeviceId: string): Promise<{ status: number; body: unknown }> {
  const sessionId = typeof body.session_id === 'string' ? body.session_id : '';
  const employeeId = typeof body.employee_id === 'string' ? body.employee_id : '';
  const taskId = typeof body.task_id === 'string' ? body.task_id : '';
  const sourceSessionId = typeof body.source_session_id === 'string' ? body.source_session_id : '';
  const messageId = typeof body.message_id === 'string' ? body.message_id : '';
  const message = typeof body.message === 'string' ? body.message : '';
  const displayMessage = typeof body.display_message === 'string' ? body.display_message : message;
  if (![sessionId, employeeId, taskId, sourceSessionId].every(value => ID.test(value)) ||
      !MESSAGE_ID.test(messageId) || !message.trim() || !displayMessage.trim())
    return failure(400, 'handoff_message_invalid', 'Invalid hand-off message');
  const deviceId = getLocalSessionDeviceId();
  const local = sessionConfig(employeeId, sessionId, storage.userDataPath);
  if (!local || local.taskId !== taskId) return failure(404, 'handoff_chat_not_found', 'Hand-off chat not found');
  if (!chainDevices(storage.userDataPath, local.sessionPath, taskId, { deviceId, employeeId, sessionId }).has(requesterDeviceId))
    return failure(403, 'handoff_relay_not_in_chain', 'The sending computer never held this task');
  const { queueForwardedHandoffMessage } = await import('../chat/follow-up-dispatch-runtime');
  await queueForwardedHandoffMessage({
    employeeId, sessionId, sessionPath: local.sessionPath, messageId, message, displayMessage,
    author: readAuthor(body.author) ?? { kind: 'unknown', id: 'unresolved-request-sender', displayName: 'Unknown sender' },
    from: { deviceId: requesterDeviceId, sessionId: sourceSessionId },
  });
  console.info('[HandoffMessage] Accepted held message', { requesterDeviceId, sessionId, messageId });
  return { status: 200, body: { success: true } };
}
