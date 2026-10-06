import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  prepareInvitationConversation,
  readInvitationConversation,
  validateInvitationRuntimeInput,
  deliverInvitationConversation,
} from './invitation-conversation-runtime';
import {
  appendSessionTimelineEntry,
  readFirstSessionTimelineMatches as readSessionTimelineEntries,
} from './session-timeline-log';
import { patchSessionConfigFile, writeSessionConfigFile } from './session-config-utils';
jest.mock('@aglit-ai/types', () => ({ participantDisplayName: (email: string) => email }), {
  virtual: true,
});
jest.mock('../../../../../public-api/src/worker/team-access-catalog', () => ({
  teamDefinition: (id: string) =>
    id === 'alpha' ? { teamId: id, companyId: 'tenant', managerName: 'Milly' } : undefined,
}));
jest.mock('../../../../../public-api/src/worker/team-access-bootstrap', () => ({
  resolveInvitationConversationScope: () => ({
    companyId: 'tenant',
    teamId: 'alpha',
    recipientEmail: 'recipient@example.net',
    deviceId: 'local',
    agentId: 'milly',
    workspaceId: 'workspace',
  }),
}));
let root: string;
let input: any;
let deps: any;
let task: any;
const sessionPath = () => path.join(root, 'agents', 'milly', 'sessions', input.sessionId);
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-invitation-test-'));
  input = {
    companyId: 'tenant',
    teamId: 'alpha',
    recipientEmail: 'recipient@example.net',
    deviceId: 'local',
    agentId: 'milly',
    workspaceId: 'workspace',
    sessionId: randomUUID(),
    invitationId: randomUUID(),
    action: 'prepare',
    inviterEmail: 'member@example.net',
    inviterName: 'Member',
    welcome: 'Hi, my name is Milly.',
  };
  task = null;
  deps = {
    storage: { getFullFilePath: (parts: string[]) => path.join(root, ...parts) },
    tasks: {
      resolveTaskBySessionId: jest.fn(async () => task),
      ensureTaskForChatSession: jest.fn(async () => {
        task = {
          id: 'task',
          ticketId: 'AGLI-1',
          ticketNumber: 1,
          workspaceId: 'workspace',
          chatSessionId: input.sessionId,
        };
        return { taskId: task.id, ticketId: task.ticketId, ticketNumber: task.ticketNumber };
      }),
    },
  };
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
it('rejects unknown, malformed and cross-tenant inputs before filesystem writes', () => {
  expect(validateInvitationRuntimeInput(input, 'local')).toEqual(input);
  for (const invalid of [
    { ...input, action: 'deliver' },
    { ...input, deliveryAttempt: randomUUID() },
    { ...input, action: 'deliver', deliveryAttempt: randomUUID(), environment: 'other' },
    { ...input, role: 'admin' },
    { ...input, sessionId: '------------------------------------' },
    { ...input, companyId: 'other' },
    { ...input, deviceId: 'other' },
    { ...input, recipientEmail: 'other@example.net' },
  ])
    expect(() => validateInvitationRuntimeInput(invalid, 'local')).toThrow();
  expect(fs.readdirSync(root)).toEqual([]);
});
it('sends once for concurrent delivery retries and retains uncertain receipts across new attempts', async () => {
  await prepareInvitationConversation(input, 'approver@example.net', deps);
  input = {
    ...input,
    action: 'deliver',
    deliveryAttempt: randomUUID(),
    environment: 'development',
  };
  expect(validateInvitationRuntimeInput(input, 'local')).toEqual(input);
  const send = jest.fn(async () => ({ delivery: 'uncertain' as const, error: 'Response lost' }));
  const results = await Promise.all(
    Array.from({ length: 5 }, () => deliverInvitationConversation(input, deps, send))
  );
  expect(send).toHaveBeenCalledTimes(1);
  expect(results.every(r => r.delivery === 'uncertain')).toBe(true);
  await deliverInvitationConversation({ ...input, deliveryAttempt: randomUUID() }, deps, send);
  expect(send).toHaveBeenCalledTimes(1);
});
it('permits a new attempt only after a proven pre-send failure and blocks missing welcome', async () => {
  const send = jest.fn(async () => ({ delivery: 'failed' as const, error: 'Alias not verified' }));
  input = {
    ...input,
    action: 'deliver',
    deliveryAttempt: randomUUID(),
    environment: 'development',
  };
  await expect(deliverInvitationConversation(input, deps, send)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  await prepareInvitationConversation(input, 'approver@example.net', deps);
  await deliverInvitationConversation(input, deps, send);
  await deliverInvitationConversation(input, deps, send);
  expect(send).toHaveBeenCalledTimes(1);
  await deliverInvitationConversation({ ...input, deliveryAttempt: randomUUID() }, deps, send);
  expect(send).toHaveBeenCalledTimes(2);
});
it('persists one canonical welcome/task for concurrent retries and reads after history grows', async () => {
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      prepareInvitationConversation(input, 'approver@example.net', deps)
    )
  );
  expect(new Set(results.map(r => r!.taskId)).size).toBe(1);
  expect(deps.tasks.ensureTaskForChatSession).toHaveBeenCalledTimes(1);
  expect(readSessionTimelineEntries(sessionPath(), { limit: 10 })).toHaveLength(2);
  const approval = readSessionTimelineEntries(sessionPath(), { limit: 1, roles: ['user'] })[0];
  expect(approval.author).toMatchObject({ kind: 'user', id: 'approver@example.net' });
  for (let i = 0; i < 110; i++)
    appendSessionTimelineEntry(sessionPath(), {
      role: 'assistant',
      timestamp: new Date().toISOString(),
      text: 'Later ' + i,
    });
  await prepareInvitationConversation(input, 'approver@example.net', deps);
  expect((await readInvitationConversation(input, deps))!.welcomeReady).toBe(true);
  expect(
    readSessionTimelineEntries(sessionPath(), {
      limit: 10,
      predicate: e => e.clientMessageId === 'invitation:' + input.invitationId,
    })
  ).toHaveLength(1);
});
it('repairs interrupted task linking without replacing explicit requester or participant edits', async () => {
  deps.tasks.ensureTaskForChatSession.mockRejectedValueOnce(new Error('interrupted'));
  await expect(prepareInvitationConversation(input, 'approver@example.net', deps)).rejects.toThrow(
    'interrupted'
  );
  const configPath = path.join(sessionPath(), 'session-config.json');
  await patchSessionConfigFile(configPath, () => ({
    requestedByEmail: 'edited@example.net',
    participants: ['edited@example.net'],
    title: 'My title',
    titleSource: 'user',
  }));
  expect(
    (await prepareInvitationConversation(input, 'approver@example.net', deps))!.welcomeReady
  ).toBe(true);
  let config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  expect(config).toMatchObject({
    requestedByEmail: 'edited@example.net',
    participants: ['edited@example.net'],
    title: 'My title',
  });
  expect(deps.tasks.ensureTaskForChatSession).toHaveBeenLastCalledWith(
    expect.objectContaining({ requestedByEmail: 'edited@example.net' })
  );
  await writeSessionConfigFile(configPath, {
    agentId: 'milly',
    requestedByEmail: 'edited@example.net',
    participants: ['edited@example.net'],
  });
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  expect(config.invitationBootstrap.invitationId).toBe(input.invitationId);
  expect((await readInvitationConversation(input, deps))!.taskId).toBe('task');
});
it('repairs a linked task without resetting its explicitly edited requester', async () => {
  await prepareInvitationConversation(input, 'approver@example.net', deps);
  task.requestedByEmail = 'edited-task@example.net';
  await patchSessionConfigFile(path.join(sessionPath(), 'session-config.json'), () => ({
    taskId: null,
  }));
  await prepareInvitationConversation(input, 'approver@example.net', deps);
  const repair = deps.tasks.ensureTaskForChatSession.mock.calls.at(-1)[0];
  expect(repair).not.toHaveProperty('requestedByEmail');
});
it('fails closed on conflicting persisted tenant binding or task ownership', async () => {
  await prepareInvitationConversation(input, 'approver@example.net', deps);
  task.workspaceId = 'other';
  await expect(prepareInvitationConversation(input, 'approver@example.net', deps)).rejects.toThrow(
    'Conflicting persisted invitation task'
  );
  task.workspaceId = 'workspace';
  await patchSessionConfigFile(path.join(sessionPath(), 'session-config.json'), () => ({
    workspaceId: 'other',
  }));
  await expect(readInvitationConversation(input, deps)).rejects.toThrow(
    'Conflicting persisted invitation scope'
  );
});
