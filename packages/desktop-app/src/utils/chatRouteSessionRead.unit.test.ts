import { readChatRouteSession } from './chatRouteSessionRead';
import { resolveChatRouteTarget } from './chatRouteTarget';

const scope = { workspaceId: 'workspace-a', deviceId: 'device-a', agentId: 'agent-a' };
describe('chat route runtime read adapter', () => {
  it('revalidates authorization for every read with explicit scope and owner resolution', async () => {
    const getChat = jest
      .fn()
      .mockResolvedValue({ success: true, conversation: { sessionId: 'session' } });
    const api = { getChat };
    await expect(readChatRouteSession(api, 'session', scope)).resolves.toBe(true);
    await expect(readChatRouteSession(api, 'session', scope)).resolves.toBe(true);
    expect(getChat).toHaveBeenCalledTimes(2);
    expect(getChat).toHaveBeenLastCalledWith(
      'session',
      null,
      { includeMessages: false, includeToolExecutions: false },
      scope.workspaceId,
      scope.deviceId,
      { revalidateAuthorization: true }
    );
  });
  it('permits task lookup only after a runtime HTTP 404', async () => {
    const getChat = jest
      .fn()
      .mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));
    const findTasks = jest.fn().mockResolvedValue([]);
    await expect(
      resolveChatRouteTarget('task', scope, {
        readSession: id => readChatRouteSession({ getChat }, id, scope),
        findTasks,
      })
    ).resolves.toBeNull();
    expect(findTasks).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 500])('does not look up tasks after HTTP %s', async status => {
    const error = Object.assign(new Error('Unavailable'), { status });
    const getChat = jest.fn().mockRejectedValue(error);
    const findTasks = jest.fn();
    await expect(
      resolveChatRouteTarget('task', scope, {
        readSession: id => readChatRouteSession({ getChat }, id, scope),
        findTasks,
      })
    ).rejects.toBe(error);
    expect(findTasks).not.toHaveBeenCalled();
  });
  it('rejects unsuccessful or empty responses instead of treating them as a missing chat', async () => {
    const getChat = jest.fn().mockResolvedValue({ success: false });
    await expect(readChatRouteSession({ getChat }, 'session', scope)).rejects.toThrow(
      'Chat unavailable'
    );
    getChat.mockResolvedValue({ success: true });
    await expect(readChatRouteSession({ getChat }, 'session', scope)).rejects.toThrow(
      'Chat unavailable'
    );
  });
});
