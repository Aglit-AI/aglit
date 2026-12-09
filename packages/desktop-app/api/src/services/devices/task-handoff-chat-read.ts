import { randomUUID } from 'node:crypto';
import type { SessionConversation } from '@aglit-ai/types';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readSessionConfig } from '../chat/chat-history-service';
import { canReceiveSessionAttention, resolveLocalAttentionOwner } from '../remote/notification-session-scope';
import { accountModelEndpoints, privateAccountDeviceChannel } from '../remote/private-account-device-channel';
import { requestPrivateDevice } from '../provider/remote-model-connection-client';
import { readCompletedSessionHandoff, readTaskReassignmentConfig } from './task-reassignment-state';

/**
 * Team-wide hand-off views. A viewer verified with one computer in a task's
 * hand-off chain reads the other hops through that computer.
 *
 * Authority stays where it was:
 * - the relaying computer admits the viewer through its normal remote boundary and
 *   requires them to be a participant of its own chat for the task;
 * - the holder admits only an enrolled team computer (task reassignment signer
 *   checks), only one that held this task (its hand-off chain), and only a viewer
 *   who is a participant of the holder's chat. It never widens a chat's audience.
 */

export const HANDOFF_READ_KEYS = [
  'includeMessages', 'includeToolExecutions', 'compactHistory', 'messageLimit', 'messageOffset',
  'messageCursor', 'historyHandoffId', 'toolExecutionLimit', 'toolExecutionOffset',
] as const;
export type HandoffChatRead = Partial<Record<(typeof HANDOFF_READ_KEYS)[number], string>>;
export type HandoffChatTarget = { deviceId: string; employeeId: string; sessionId: string };
type ReaderResult = { status: number; body: unknown };
type Reader = (input: { sessionId: string; employeeId: string; read: HandoffChatRead }) => Promise<ReaderResult>;

let localReader: Reader | null = null;
/** The chats router registers its own GET /chats/:sessionId handler so peer reads stay identical. */
export function registerHandoffChatReader(reader: Reader) {
  localReader = reader;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;
const failure = (status: number, code: string, error: string) => ({ status, body: { success: false, code, error } });

export function readHandoffChatQuery(query: Record<string, unknown>): HandoffChatRead {
  const read: HandoffChatRead = {};
  for (const key of HANDOFF_READ_KEYS) {
    const value = query[key];
    if (typeof value === 'string' && value.length <= 8192) read[key] = value;
  }
  return read;
}

function sessionConfig(employeeId: string, sessionId: string, userDataPath: string) {
  const sessionPath = employeeStoragePath(userDataPath, employeeId, 'sessions', sessionId);
  const config = readSessionConfig(sessionPath) as Record<string, unknown> | null;
  if (!config || (config.employeeId && config.employeeId !== employeeId)) return null;
  return { sessionPath, config, taskId: typeof config.taskId === 'string' ? config.taskId : null };
}

async function viewerIsParticipant(storage: FileStorageManager, employeeId: string, sessionId: string, viewerEmail: string) {
  const localOwnerEmail = await resolveLocalAttentionOwner(storage, getLocalSessionDeviceId());
  try {
    return canReceiveSessionAttention(storage, { employeeId, sessionId, viewerEmail, localOwnerEmail, recipientEmails: [] });
  } catch {
    return false;
  }
}

/** Computers that held this chat's task, as this chat's own records say. */
function chainDevices(userDataPath: string, sessionPath: string, taskId: string, self: HandoffChatTarget) {
  const devices = new Set<string>();
  const activity = readTaskReassignmentConfig(sessionPath);
  if (activity.origin?.deviceId) devices.add(activity.origin.deviceId);
  for (const move of activity.history) {
    devices.add(move.source.deviceId);
    devices.add(move.destination.deviceId);
  }
  const outgoing = readCompletedSessionHandoff(userDataPath, taskId, self);
  if (outgoing?.destination?.deviceId) devices.add(outgoing.destination.deviceId);
  devices.delete(self.deviceId);
  return devices;
}

/** Holder side of `read_chat`: called after the signer is verified as an enrolled team computer. */
export async function readHandoffChatForPeer(storage: FileStorageManager, body: Record<string, unknown>,
  requesterDeviceId: string): Promise<ReaderResult> {
  const sessionId = typeof body.session_id === 'string' ? body.session_id : '';
  const employeeId = typeof body.employee_id === 'string' ? body.employee_id : '';
  const taskId = typeof body.task_id === 'string' ? body.task_id : '';
  const viewerEmail = typeof body.viewer_email === 'string' ? body.viewer_email.trim().toLowerCase() : '';
  if (![sessionId, employeeId, taskId].every(value => ID.test(value)) || !viewerEmail)
    return failure(400, 'handoff_read_invalid', 'Invalid hand-off read');
  const deviceId = getLocalSessionDeviceId();
  const local = sessionConfig(employeeId, sessionId, storage.userDataPath);
  // Same answer for a missing chat and another task's chat: no probing by id.
  if (!local || local.taskId !== taskId) return failure(404, 'handoff_chat_not_found', 'Hand-off chat not found');
  if (!chainDevices(storage.userDataPath, local.sessionPath, taskId, { deviceId, employeeId, sessionId }).has(requesterDeviceId))
    return failure(403, 'handoff_relay_not_in_chain', 'The relaying computer never held this task');
  if (!(await viewerIsParticipant(storage, employeeId, sessionId, viewerEmail)))
    return failure(403, 'handoff_viewer_not_participant', 'The viewer is not a participant of this chat');
  if (!localReader) return failure(503, 'handoff_read_unavailable', 'Chat reads are not ready');
  const raw = body.read && typeof body.read === 'object' && !Array.isArray(body.read)
    ? readHandoffChatQuery(body.read as Record<string, unknown>) : {};
  return localReader({ sessionId, employeeId, read: raw });
}

/** Relaying side: the viewer reached this computer but not the holder. */
export async function relayHandoffChatRead(storage: FileStorageManager, input: {
  viewerEmail: string;
  via: { employeeId: string; sessionId: string };
  target: HandoffChatTarget;
  read: HandoffChatRead;
  signal?: AbortSignal;
}): Promise<ReaderResult> {
  const { via, target } = input;
  const viewerEmail = input.viewerEmail.trim().toLowerCase();
  if (![via.employeeId, via.sessionId, target.deviceId, target.employeeId, target.sessionId].every(value => ID.test(value)))
    return failure(400, 'handoff_read_invalid', 'Invalid hand-off read');
  const local = sessionConfig(via.employeeId, via.sessionId, storage.userDataPath);
  if (!local?.taskId) return failure(404, 'handoff_chat_not_found', 'Hand-off chat not found');
  if (!(await viewerIsParticipant(storage, via.employeeId, via.sessionId, viewerEmail)))
    return failure(403, 'handoff_viewer_not_participant', 'The viewer is not a participant of this chat');
  if (target.deviceId === getLocalSessionDeviceId())
    return failure(400, 'handoff_read_invalid', 'Read this computer directly');
  const endpoint = (await accountModelEndpoints(storage)).find(value => value.device_id === target.deviceId);
  if (!endpoint) return failure(409, 'handoff_holder_not_team_computer',
    'The computer holding this task is not an enrolled computer of this team');
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(45_000);
    response = await requestPrivateDevice(privateAccountDeviceChannel(storage, endpoint), 'exchangeTaskReassignment', {
      version: 1, operation: 'read_chat', request_id: randomUUID(), task_id: local.taskId,
      employee_id: target.employeeId, session_id: target.sessionId, viewer_email: viewerEmail, read: input.read,
    }, input.signal ? AbortSignal.any([input.signal, timeout]) : timeout);
  } catch (error) {
    console.warn('[HandoffChatRelay] Holder unreachable', {
      targetDeviceId: target.deviceId, error: error instanceof Error ? error.message : String(error),
    });
    return failure(503, 'handoff_holder_unreachable', 'The computer holding this task is unreachable');
  }
  const result = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const code = typeof result?.code === 'string' && /^handoff_[a-z_]+$/.test(result.code) ? result.code
      : response.status === 400 ? 'handoff_relay_unsupported' : 'handoff_relay_denied';
    console.warn('[HandoffChatRelay] Holder refused', { targetDeviceId: target.deviceId, status: response.status, code });
    const status = response.status === 404 ? 404 : response.status === 400 ? 409 : response.status >= 500 ? 503 : 403;
    return failure(status, code, code === 'handoff_relay_unsupported'
      ? 'The computer holding this task runs an older app that cannot share hand-off views'
      : typeof result?.error === 'string' ? result.error.slice(0, 200) : 'Hand-off read denied');
  }
  const conversation = result?.conversation as SessionConversation | undefined;
  if (!conversation || conversation.id !== target.sessionId || conversation.employeeId !== target.employeeId)
    return failure(502, 'handoff_relay_identity', 'The holder returned a different chat');
  return {
    status: 200,
    body: {
      success: true,
      conversation: {
        ...conversation,
        sessionContext: {
          ...conversation.sessionContext,
          deviceId: target.deviceId,
          handoffRelayDeviceId: getLocalSessionDeviceId(),
        },
      },
    },
  };
}
