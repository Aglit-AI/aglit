import { getMessageOriginLink } from './messageOrigin';

const origin = {
  kind: 'task',
  title: 'Review branches',
  agentId: 'agle',
  sessionId: 'source-chat',
  deviceId: 'source-device',
  workspaceId: 'source-workspace',
  taskId: 'source-task',
  ticketId: 'AGLI-2657',
};
const message = (value: unknown = origin) => ({
  metadata: { author: { kind: 'agent', id: 'agle', origin: value } },
});

it.each([
  ['task', 'task'],
  ['chat', 'chat'],
  ['project', 'Project'],
])('links the sending %s to its exact chat', (kind, label) => {
  expect(getMessageOriginLink(message({ ...origin, kind }))).toEqual({
    label: `Sent from ${label} ${kind === 'task' ? 'AGLI-2657' : 'Review branches'}`,
    href: '/employees/source-device/chats/source-chat?workspaceId=source-workspace',
  });
});
it('uses the persisted task ID when a public ticket is unavailable', () => {
  expect(getMessageOriginLink(message({ ...origin, ticketId: undefined }))?.label).toBe(
    'Sent from task source-task'
  );
  expect(
    getMessageOriginLink(message({ ...origin, ticketId: undefined, taskId: undefined }))
  ).toBeNull();
});
it('does not infer source from a requester, receiving task or prose', () => {
  expect(
    getMessageOriginLink({
      metadata: { taskId: 'receiving-task', requestedByEmail: 'allen@aglit.ai' },
    })
  ).toBeNull();
  expect(getMessageOriginLink({ metadata: { author: { kind: 'agent', id: 'agle' } } })).toBeNull();
});
it.each([
  { ...origin, agentId: 'mike' },
  { ...origin, deviceId: '../other' },
  { ...origin, sessionId: '' },
  { ...origin, kind: 'unknown' },
  { ...origin, title: '' },
])('rejects malformed or mismatched provenance', invalid => {
  expect(getMessageOriginLink(message(invalid))).toBeNull();
});
