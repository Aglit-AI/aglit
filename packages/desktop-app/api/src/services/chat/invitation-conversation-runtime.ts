import * as fs from 'node:fs';
import * as path from 'node:path';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { TaskService } from '../task/task-service';
import { teamDefinition } from '../../../../../public-api/src/worker/team-access-catalog';
import { resolveInvitationConversationScope } from '../../../../../public-api/src/worker/team-access-bootstrap';
import type { PersistedInvitationChat } from '../../../../../public-api/src/worker/team-access-bootstrap';
import type { InvitationConversationScope } from '../../../../../public-api/src/worker/team-access-state';
import { getAgentSessionPath } from './session-path-resolver';
import { ensureSessionConfigFile, patchSessionConfigFile } from './session-config-utils';
import {
  appendSessionTimelineEntry,
  readFirstSessionTimelineMatches as readSessionTimelineEntries,
} from './session-timeline-log';
import { createAuthenticatedUserAuthor } from './message-sender-context';
import type { InvitationDeliveryResult } from './invitation-email-sender';
import type { components } from '../../../../../types/src/generated/invitation-runtime-api';

export type InvitationRuntimeInput = components['schemas']['InvitationRuntimeInput'];
const scopeKeys = [
  'companyId',
  'teamId',
  'recipientEmail',
  'deviceId',
  'agentId',
  'workspaceId',
  'sessionId',
  'invitationId',
] as const;
export class InvitationRuntimeError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409 = 409
  ) {
    super(message);
  }
}
/** Unknown inputs are rejected before paths, history or tasks are touched. Signature verification happens at the parent route. */
export function validateInvitationRuntimeInput(
  body: unknown,
  localDeviceId: string
): InvitationRuntimeInput {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new InvitationRuntimeError('Invalid inputs', 400);
  const record = body as Record<string, unknown>;
  const requiredKeys = [...scopeKeys, 'action', 'inviterEmail', 'inviterName', 'welcome'];
  const keys = [
    ...requiredKeys,
    ...(record.action === 'deliver' ? ['environment', 'deliveryAttempt'] : []),
  ];
  if (
    Object.keys(record).some(key => !keys.includes(key as never)) ||
    keys.some(key => typeof record[key] !== 'string') ||
    !['read', 'prepare', 'deliver'].includes(record.action as string) ||
    (record.action === 'deliver' &&
      (!['development', 'production'].includes(record.environment as string) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          record.deliveryAttempt as string
        ))) ||
    scopeKeys.some(
      key => !(record[key] as string).trim() || (record[key] as string).length > 254
    ) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      record.sessionId as string
    ) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      record.invitationId as string
    ) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(record.inviterEmail as string) ||
    (record.inviterName as string).length > 120 ||
    !(record.welcome as string).trim() ||
    (record.welcome as string).length > 10000
  )
    throw new InvitationRuntimeError('Invalid or unknown inputs', 400);
  const input = record as InvitationRuntimeInput;
  const team = teamDefinition(input.teamId);
  if (!team || input.companyId !== team.companyId || input.deviceId !== localDeviceId)
    throw new InvitationRuntimeError('Canonical invitation target required', 403);
  const expected = resolveInvitationConversationScope(team, input.recipientEmail);
  if (
    Object.keys(expected).some(
      key =>
        input[key as keyof InvitationConversationScope] !==
        expected[key as keyof InvitationConversationScope]
    )
  )
    throw new InvitationRuntimeError('Canonical invitation target required', 403);
  return input;
}
function assertBinding(config: Record<string, unknown>, input: InvitationRuntimeInput) {
  const binding = config.invitationBootstrap as Record<string, unknown> | undefined;
  if (
    !binding ||
    scopeKeys.some(key => binding[key] !== input[key]) ||
    config.agentId !== input.agentId ||
    config.workspaceId !== input.workspaceId ||
    config.deviceId !== input.deviceId
  )
    throw new InvitationRuntimeError('Conflicting persisted invitation scope');
}
function readConfig(configPath: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
function timelineMessage(entry: unknown): Record<string, unknown> {
  return entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
}
type Dependencies = {
  storage: FileStorageManager;
  tasks: Pick<TaskService, 'ensureTaskForChatSession' | 'resolveTaskBySessionId'>;
};
/** Uses the real task index and canonical append-only chat timeline. No parallel conversation store or inference. */
export async function readInvitationConversation(
  input: InvitationRuntimeInput,
  deps: Dependencies
): Promise<PersistedInvitationChat | null> {
  const sessionPath = getAgentSessionPath(deps.storage, input.agentId, input.sessionId);
  const config = readConfig(path.join(sessionPath, 'session-config.json'));
  if (!config) return null;
  assertBinding(config, input);
  const task = await deps.tasks.resolveTaskBySessionId(input.sessionId);
  if (
    !task ||
    task.workspaceId !== input.workspaceId ||
    task.chatSessionId !== input.sessionId ||
    !task.ticketId ||
    config.taskId !== task.id ||
    config.ticketId !== task.ticketId
  )
    throw new InvitationRuntimeError('Persisted invitation task is incomplete');
  const messageId = 'invitation:' + input.invitationId;
  const welcomeReady = readSessionTimelineEntries(sessionPath, {
    limit: 1,
    roles: ['assistant'],
    predicate: entry => timelineMessage(entry).clientMessageId === messageId,
  }).some(
    entry =>
      timelineMessage(entry).clientMessageId === messageId &&
      timelineMessage(entry).text === input.welcome
  );
  return {
    companyId: input.companyId,
    teamId: input.teamId,
    recipientEmail: input.recipientEmail,
    deviceId: input.deviceId,
    agentId: input.agentId,
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    taskId: task.id,
    ticketId: task.ticketId,
    welcomeClientMessageId: messageId,
    welcomeReady,
  };
}
const preparations = new Map<string, Promise<unknown>>();
const deliveries = new Map<string, Promise<InvitationDeliveryResult>>();
/** Durable pre-dispatch receipt prevents repeated sends after a lost worker/device response. */
export async function deliverInvitationConversation(
  input: InvitationRuntimeInput,
  deps: Dependencies,
  send: () => Promise<InvitationDeliveryResult>
): Promise<InvitationDeliveryResult> {
  const key = getAgentSessionPath(deps.storage, input.agentId, input.sessionId);
  const previous = deliveries.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      const conversation = await readInvitationConversation(input, deps);
      if (!conversation?.welcomeReady)
        throw new InvitationRuntimeError('Persisted invitation welcome required');
      const configPath = path.join(key, 'session-config.json');
      let prior: Record<string, unknown> | undefined;
      await patchSessionConfigFile(configPath, config => {
        assertBinding(config, input);
        prior = config.invitationDelivery as Record<string, unknown> | undefined;
        if (prior && (prior.attempt === input.deliveryAttempt || prior.delivery !== 'failed'))
          return {};
        return {
          invitationDelivery: {
            attempt: input.deliveryAttempt,
            delivery: 'uncertain',
            error: 'Invitation delivery was dispatched; reconcile before retrying.',
          },
        };
      });
      if (prior && (prior.attempt === input.deliveryAttempt || prior.delivery !== 'failed'))
        return {
          delivery: prior.delivery as InvitationDeliveryResult['delivery'],
          ...(typeof prior.error === 'string' ? { error: prior.error } : {}),
          ...(typeof prior.messageId === 'string' ? { messageId: prior.messageId } : {}),
        };
      const result = await send().catch(() => ({
        delivery: 'uncertain' as const,
        error: 'Invitation delivery response was interrupted; reconcile before retrying.',
      }));
      await patchSessionConfigFile(configPath, config => {
        assertBinding(config, input);
        return { invitationDelivery: { attempt: input.deliveryAttempt, ...result } };
      });
      return result;
    });
  deliveries.set(key, next);
  try {
    return await next;
  } finally {
    if (deliveries.get(key) === next) deliveries.delete(key);
  }
}
export async function prepareInvitationConversation(
  input: InvitationRuntimeInput,
  actorEmail: string,
  deps: Dependencies
) {
  const key = getAgentSessionPath(deps.storage, input.agentId, input.sessionId);
  const previous = preparations.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => prepareInvitationConversationSerial(input, actorEmail, deps));
  preparations.set(key, next);
  try {
    return await next;
  } finally {
    if (preparations.get(key) === next) preparations.delete(key);
  }
}
async function prepareInvitationConversationSerial(
  input: InvitationRuntimeInput,
  actorEmail: string,
  deps: Dependencies
) {
  if (!createAuthenticatedUserAuthor(actorEmail))
    throw new InvitationRuntimeError('Authenticated approver required', 403);
  const sessionPath = getAgentSessionPath(deps.storage, input.agentId, input.sessionId);
  const configPath = path.join(sessionPath, 'session-config.json');
  const timestamp = new Date().toISOString();
  await ensureSessionConfigFile(
    configPath,
    {
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      deviceId: input.deviceId,
      sessionId: input.sessionId,
      title: 'Meet ' + teamDefinition(input.teamId)!.managerName,
      createdAt: timestamp,
      requestedByEmail: input.recipientEmail,
      remoteAuth: { authMode: 'email', userEmail: input.recipientEmail },
      invitationBootstrap: {
        ...Object.fromEntries(scopeKeys.map(key => [key, input[key]])),
        approvedByEmail: actorEmail,
      },
    },
    current => {
      assertBinding(current, input);
      return {};
    }
  );
  const config = readConfig(configPath)!;
  assertBinding(config, input);
  const linked = await deps.tasks.resolveTaskBySessionId(input.sessionId);
  if (
    linked &&
    (linked.workspaceId !== input.workspaceId || linked.chatSessionId !== input.sessionId)
  )
    throw new InvitationRuntimeError('Conflicting persisted invitation task');
  const task =
    linked?.ticketId && config.taskId === linked.id
      ? { taskId: linked.id, ticketId: linked.ticketId, ticketNumber: linked.ticketNumber }
      : await deps.tasks.ensureTaskForChatSession({
          sessionId: input.sessionId,
          agentId: input.agentId,
          workspaceId: input.workspaceId,
          title: 'Meet ' + teamDefinition(input.teamId)!.managerName,
          // A linked task may contain deliberate requester edits. Repair only its
          // missing ticket/config link; seed a new task from the preserved config.
          ...(!linked && typeof config.requestedByEmail === 'string'
            ? { requestedByEmail: config.requestedByEmail }
            : {}),
          startedByUserTurn: false,
        });
  if (!task?.ticketId) throw new InvitationRuntimeError('Invitation task is preparing');
  await patchSessionConfigFile(configPath, current => {
    assertBinding(current, input);
    return { ...task };
  });
  const messageId = 'invitation:' + input.invitationId;
  const timeline = readSessionTimelineEntries(sessionPath, {
    limit: 2,
    predicate: entry =>
      timelineMessage(entry).clientMessageId === messageId ||
      timelineMessage(entry).clientMessageId === messageId + ':approval',
  });
  if (!timeline.some(entry => timelineMessage(entry).clientMessageId === messageId + ':approval'))
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      timestamp,
      clientMessageId: messageId + ':approval',
      author: createAuthenticatedUserAuthor(actorEmail),
      text:
        'Approved invitation for ' +
        input.recipientEmail +
        ' requested by ' +
        input.inviterEmail +
        '.',
    });
  if (!timeline.some(entry => timelineMessage(entry).clientMessageId === messageId))
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      timestamp,
      clientMessageId: messageId,
      text: input.welcome,
    });
  return readInvitationConversation(input, deps);
}
