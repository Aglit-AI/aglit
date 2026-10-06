import { buildTaskChatRouteLink } from './taskChatRouteLink';

const task = {
  id: 'task-uuid',
  workspaceId: 'workspace/a',
  chatTarget: {
    sessionId: 'original-chat',
    deviceId: 'employee/a',
    agentId: 'original-agent',
    workspaceId: 'workspace/a',
  },
};

describe('buildTaskChatRouteLink', () => {
  it('uses canonical routing and the bound device with an explicit workspace', () => {
    expect(buildTaskChatRouteLink(task)).toBe(
      '/employees/employee%2Fa/chats/task-uuid?workspaceId=workspace%2Fa'
    );
  });
  it('does not guess a target when the binding is missing or belongs to another workspace', () => {
    expect(buildTaskChatRouteLink({ ...task, chatTarget: undefined })).toBeNull();
    expect(buildTaskChatRouteLink({ ...task, workspaceId: 'other' })).toBeNull();
  });
});
