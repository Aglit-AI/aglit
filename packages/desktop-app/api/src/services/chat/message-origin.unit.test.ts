import type { Task } from '@aglit-ai/types';
import { buildMessageOrigin } from './message-origin';

const identity = { agentId: 'agle', sessionId: 'source-chat', deviceId: 'agle-device' };
const config = {
  agentId: 'agle',
  taskId: 'source-task',
  workspaceId: 'workspace',
  title: 'Source conversation',
};
const task = {
  id: 'source-task',
  name: 'Review branches',
  kind: 'task',
  ticketId: 'AGLI-2657',
  workspaceId: 'workspace',
  chatSessionId: 'source-chat',
} as Task;

it.each(['task', 'project'] as const)('retains the sending %s and its exact chat', kind => {
  expect(buildMessageOrigin(identity, config, { ...task, kind })).toEqual({
    ...identity,
    kind,
    title: 'Review branches',
    taskId: 'source-task',
    ticketId: 'AGLI-2657',
    workspaceId: 'workspace',
  });
});
it('labels an ordinary sending chat using its own title', () => {
  expect(buildMessageOrigin(identity, { ...config, taskId: undefined })).toEqual({
    ...identity,
    kind: 'chat',
    title: 'Source conversation',
    workspaceId: 'workspace',
  });
});
it('does not mislabel an unrelated or receiving task as the source', () => {
  expect(
    buildMessageOrigin(identity, config, { ...task, chatSessionId: 'receiving-chat' })?.kind
  ).toBe('chat');
  expect(
    buildMessageOrigin(identity, config, { ...task, id: 'receiving-task' })?.taskId
  ).toBeUndefined();
});
it('does not expose an origin for a different owner or unknown workspace', () => {
  expect(buildMessageOrigin(identity, { ...config, agentId: 'mike' }, task)).toBeUndefined();
  expect(buildMessageOrigin(identity, { agentId: 'agle' })).toBeUndefined();
  expect(buildMessageOrigin(identity, { agentId: 'agle' }, task)).toBeUndefined();
});
