import { buildMessageOrigin } from './message-origin';
import { projectTaskAssignmentPresentation } from './task-assignment-presentation';
import {
  buildTaskMessagePresentation,
  projectTaskMessagePresentation,
  projectTaskMessageTimelineEntry,
} from './task-message-presentation';

const destination = {
  kind: 'task' as const,
  title: 'Review change',
  ticketId: 'AGLI-21',
  agentId: 'agle',
  sessionId: 'review',
  deviceId: 'device',
};
const sender = {
  kind: 'agent',
  id: 'agle',
  displayName: 'Agle',
  origin: { sessionId: 'source' },
};

it('preserves same-agent cross-chat identity and the canonical destination', () => {
  expect(buildTaskMessagePresentation(sender, destination, 'Please review.', 'Agle')).toMatchObject(
    {
      taskMessage: {
        senderName: 'Agle',
        destinationLabel: 'Agle (AGLI-21)',
        message: 'Please review.',
      },
      navigation: {
        path: '/employees/device/chats/review',
        sessionId: 'review',
        agentId: 'agle',
        deviceId: 'device',
      },
    }
  );
});

it('projects a delivered receipt into a stable primary history card, never from send arguments', () => {
  const entry = {
    role: 'tool',
    tool_name: 'p1_employee',
    tool_use_id: 'send-one',
    timestamp: '2026-10-07T17:00:00.000Z',
    content: 'sent',
    arguments: { action: 'continue', message: 'Untrusted request body' },
    metadata: {
      isExecuting: false,
      ...buildTaskMessagePresentation(sender, destination, 'Accepted message', 'Agle'),
    },
  } as any;
  expect(projectTaskMessageTimelineEntry(entry, 'source', 'agle')).toMatchObject({
    id: 'source:agle:task-message:send-one',
    role: 'system',
    toolUseId: 'send-one',
    metadata: {
      source: 'task_message',
      taskMessage: { message: 'Accepted message', destinationLabel: 'Agle (AGLI-21)' },
    },
  });
  expect(
    projectTaskMessageTimelineEntry({ ...entry, metadata: {} }, 'source', 'agle')
  ).toBeUndefined();
  expect(
    projectTaskMessageTimelineEntry(
      { ...entry, metadata: { ...entry.metadata, isExecuting: true } },
      'source',
      'agle'
    )
  ).toBeUndefined();
});

it('does not invent a receipt for human, operator, self-chat, or unresolved delivery', () => {
  for (const author of [
    { ...sender, kind: 'user' },
    { ...sender, role: 'operator' },
    { ...sender, displayName: undefined },
    { ...sender, origin: { sessionId: 'review' } },
  ])
    expect(buildTaskMessagePresentation(author, destination, 'hello', 'Agle')).toEqual({});
  expect(buildTaskMessagePresentation(sender, undefined, 'hello', 'Agle')).toEqual({});
  expect(buildTaskMessagePresentation(sender, destination, 'hello', undefined)).toEqual({});
});
it('labels an untracked chat by its canonical recipient and never exposes an internal task ID', () => {
  const origin = buildMessageOrigin(
    { agentId: 'agle', sessionId: 'chat', deviceId: 'device' },
    {
      agentId: 'agle',
      workspaceId: 'workspace',
      taskId: 'internal-task',
      title: 'Discussion',
    }
  );
  expect(buildTaskMessagePresentation(sender, origin, 'hello', 'Agle')).toMatchObject({
    taskMessage: { destinationLabel: 'Agle' },
  });
});
it('retains bounded receipts through history projection and rejects mismatched navigation', () => {
  const receipt = buildTaskMessagePresentation(sender, destination, 'x'.repeat(9000), 'Agle');
  const projected = projectTaskAssignmentPresentation({
    ...receipt,
    result: { secret: 'nested delivery payload' },
  });
  expect((projected.taskMessage as any).message).toHaveLength(8000);
  expect(projected.navigation).toEqual(receipt.navigation);
  expect(projected.result).toBeUndefined();
  expect(
    projectTaskMessagePresentation({
      ...receipt,
      navigation: {
        ...(receipt.navigation as object),
        path: '/employees/other/chats/review',
      },
    }).navigation
  ).toBeUndefined();
});

it('preserves a workspace-free Mike-to-Agle receipt through live and history projection', () => {
  const receipt = buildTaskMessagePresentation(
    { ...sender, id: 'mike', displayName: 'Mike' },
    { ...destination, title: 'Task' },
    'Implement the saved Approvals and Clarification Needed dialog in this original task.',
    'Agle'
  );
  expect(receipt.taskMessage).toMatchObject({
    senderName: 'Mike',
    destinationLabel: 'Agle (AGLI-21)',
  });
  expect(projectTaskMessagePresentation(receipt)).toEqual(receipt);
});

it('retains exact legacy chat links while rejecting incomplete or mismatched targets', () => {
  const receipt = buildTaskMessagePresentation(sender, destination, 'hello', 'Agle');
  const navigation = receipt.navigation as Record<string, unknown>;
  const legacy = {
    ...navigation,
    workspaceId: 'workspace',
    path: '/devices/device/workspaces/workspace/chats/review',
  };
  expect(projectTaskMessagePresentation({ ...receipt, navigation: legacy }).navigation).toEqual(
    legacy
  );
  for (const invalid of [
    { ...navigation, agentId: undefined },
    { ...navigation, deviceId: undefined },
    { ...legacy, workspaceId: 'other' },
    { ...navigation, path: '/employees/device/chats/other' },
  ])
    expect(
      projectTaskMessagePresentation({ ...receipt, navigation: invalid }).navigation
    ).toBeUndefined();
});
