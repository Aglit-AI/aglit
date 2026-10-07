import { buildTaskChatRouteLink } from './taskChatRouteLink';

const task = {
  id: 'task-uuid',
  chatTarget: {
    sessionId: 'original-chat',
    deviceId: 'employee/a',
    agentId: 'original-agent',
    },
};

describe('buildTaskChatRouteLink', () => {
  it('uses canonical routing and the bound device ', () => {
    expect(buildTaskChatRouteLink(task)).toBe(
      '/employees/employee%2Fa/chats/task-uuid'
    );
  });
  it('does not guess a target when the binding is missing', () => {
    expect(buildTaskChatRouteLink({ ...task, chatTarget: undefined })).toBeNull();
    expect(buildTaskChatRouteLink({ ...task, chatTarget: { ...task.chatTarget, deviceId: '' } })).toBeNull();
  });
});
