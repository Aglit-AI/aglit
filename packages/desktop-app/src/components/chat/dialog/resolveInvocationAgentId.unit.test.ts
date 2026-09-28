import { resolveSessionActionAgentId } from './resolveInvocationAgentId';

describe('existing chat action identity', () => {
  it('uses the matching chat owner instead of the selected employee for approvals and sends', () => {
    expect(
      resolveSessionActionAgentId(
        'eglit-chat',
        { id: 'eglit-chat', agentId: 'aglit-eglit-agent' },
        { id: 'eglit-chat', agentId: 'aglit-agle-agent' },
        'aglit-agle-agent'
      )
    ).toBe('aglit-eglit-agent');
  });

  it('ignores another chat owner when targeting a different session', () => {
    expect(
      resolveSessionActionAgentId(
        'eglit-chat',
        { id: 'other-chat', agentId: 'aglit-agle-agent' },
        { id: 'eglit-chat', agentId: 'aglit-eglit-agent' },
        'aglit-agle-agent'
      )
    ).toBe('aglit-eglit-agent');
  });
});
