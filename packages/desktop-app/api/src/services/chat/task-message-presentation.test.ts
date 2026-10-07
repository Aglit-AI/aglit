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
  workspaceId: 'workspace',
};
const sender = {
  kind: 'agent',
  id: 'agle',
  displayName: 'Agle',
  origin: { sessionId: 'source' },
};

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
      ...buildTaskMessagePresentation(sender, destination, 'Accepted message'),
    },
  } as any;
  expect(projectTaskMessageTimelineEntry(entry, 'source', 'agle')).toMatchObject({
    id: 'source:agle:task-message:send-one',
    role: 'system',
    toolUseId: 'send-one',
    metadata: {
      source: 'task_message',
      taskMessage: { message: 'Accepted message', destinationLabel: 'AGLI-21' },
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

it('preserves same-agent cross-chat identity and the canonical destination', () => {
  expect(buildTaskMessagePresentation(sender, destination, 'Please review.')).toMatchObject({
    taskMessage: {
      senderName: 'Agle',
      destinationLabel: 'AGLI-21',
      message: 'Please review.',
    },
    navigation: {
      sessionId: 'review',
      agentId: 'agle',
      deviceId: 'device',
      workspaceId: 'workspace',
    },
  });
});
it('does not invent a receipt for human, operator, self-chat, or unresolved delivery', () => {
  for (const author of [
    { ...sender, kind: 'user' },
    { ...sender, role: 'operator' },
    { ...sender, displayName: undefined },
    { ...sender, origin: { sessionId: 'review' } },
  ])
    expect(buildTaskMessagePresentation(author, destination, 'hello')).toEqual({});
  expect(buildTaskMessagePresentation(sender, undefined, 'hello')).toEqual({});
});
it('labels an untracked chat by its title and never exposes an internal task ID', () => {
  const origin = buildMessageOrigin(
    { agentId: 'agle', sessionId: 'chat', deviceId: 'device' },
    {
      agentId: 'agle',
      workspaceId: 'workspace',
      taskId: 'internal-task',
      title: 'Discussion',
    }
  );
  expect(buildTaskMessagePresentation(sender, origin, 'hello')).toMatchObject({
    taskMessage: { destinationLabel: 'Discussion' },
  });
});
it('retains bounded receipts through history projection and rejects mismatched navigation', () => {
  const receipt = buildTaskMessagePresentation(sender, destination, 'x'.repeat(9000));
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
