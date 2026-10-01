import { resolveTaskContinuationSender } from './task-continuation-sender';
import { withTaskContinuationAuthor } from './task-continuation-author';

describe('task continuation caller provenance', () => {
  it('retains the agent sender even when it owns both source and destination chats', async () => {
    const getAgent = jest.fn(async () => ({ name: 'Mike' }));
    expect(
      await resolveTaskContinuationSender(
        {
          id: 'tool-call',
          agentId: 'aglit-mike-agent',
          sessionId: 'parent-monitor',
          metadata: { requestedByEmail: 'allen@aglit.ai' },
        },
        getAgent
      )
    ).toEqual({
      author: { kind: 'agent', id: 'aglit-mike-agent', displayName: 'Mike' },
    });
    expect(getAgent).toHaveBeenCalledWith('aglit-mike-agent');
  });

  it('preserves only the current authenticated human sender metadata', async () => {
    const getAgent = jest.fn();
    expect(
      await resolveTaskContinuationSender(
        {
          id: 'human-call',
          agentId: 'receiving-agent',
          metadata: {
            userInitiated: true,
            remoteAuth: { userEmail: 'human@example.com', token: 'discard' },
            taskRunOwnerId: 'caller-owner',
            requestedByEmail: 'another@example.com',
          },
        },
        getAgent
      )
    ).toEqual({
      userMetadata: { userInitiated: true, remoteAuth: { userEmail: 'human@example.com' } },
    });
    expect(getAgent).not.toHaveBeenCalled();
  });

  it('preserves authenticated delegation author ahead of receiving execution identity', async () => {
    const author = { kind: 'agent' as const, id: 'manager', displayName: 'Manager' };
    const getAgent = jest.fn();
    expect(
      await resolveTaskContinuationSender(
        withTaskContinuationAuthor(
          {
            id: 'delegation',
            agentId: 'receiving-agent',
          },
          author
        ),
        getAgent
      )
    ).toEqual({ author });
    expect(getAgent).not.toHaveBeenCalled();
  });

  it('labels unknown internal recovery as the runtime rather than the task requester', async () => {
    expect(
      await resolveTaskContinuationSender(
        {
          id: 'internal',
          metadata: { requestedByEmail: 'allen@aglit.ai' },
        },
        jest.fn()
      )
    ).toEqual({
      author: { kind: 'agent', id: 'task-runtime', displayName: 'Task runtime' },
    });
  });
});
