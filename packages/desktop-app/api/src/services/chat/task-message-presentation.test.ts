import { buildMessageOrigin } from './message-origin';
import { projectTaskAssignmentPresentation } from './task-assignment-presentation';
import {
  buildTaskMessagePresentation,
  projectTaskMessagePresentation,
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
const sender = { kind: 'agent', id: 'agle', displayName: 'Agle', origin: { sessionId: 'source' } };

it('preserves same-agent cross-chat identity and the canonical destination', () => {
  expect(buildTaskMessagePresentation(sender, destination, 'Please review.')).toMatchObject({
    taskMessage: { senderName: 'Agle', destinationLabel: 'AGLI-21', message: 'Please review.' },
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
    { agentId: 'agle', workspaceId: 'workspace', taskId: 'internal-task', title: 'Discussion' }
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
      navigation: { ...(receipt.navigation as object), path: '/employees/other/chats/review' },
    }).navigation
  ).toBeUndefined();
});
