import type { Task } from '@aglit-ai/types';
import { resolveChatRouteTarget } from './chatRouteTarget';

const scope = { workspaceId: 'workspace-a', deviceId: 'manager-device', agentId: 'manager' };
const target = {
  workspaceId: 'workspace-a',
  deviceId: 'employee-device',
  agentId: 'employee',
  sessionId: 'original-session',
};
const task = {
  id: '4b8a5d33-88ec-40a4-b4f3-903ae7247089',
  ticketId: 'OTHER-2679',
  workspaceId: 'workspace-a',
  chatTarget: target,
} as Task;
const reads = () => ({
  readSession: jest.fn(async (id: string) => id === target.sessionId),
  findTasks: jest.fn(async () => [task]),
});

describe('resolveChatRouteTarget', () => {
  it('keeps existing session URLs and does not search tasks', async () => {
    const api = reads();
    api.readSession.mockResolvedValue(true);
    expect(await resolveChatRouteTarget('existing-session', scope, api)).toEqual({
      ...scope,
      sessionId: 'existing-session',
    });
    expect(api.findTasks).not.toHaveBeenCalled();
  });
  it.each([task.id, task.ticketId!, 'other-2679'])(
    'opens the exact original binding for %s',
    async id => {
      const api = reads();
      expect(await resolveChatRouteTarget(id, scope, api)).toEqual(target);
      expect(api.findTasks).toHaveBeenCalledWith(id, scope);
      expect(api.readSession).toHaveBeenLastCalledWith(target.sessionId, {
        workspaceId: target.workspaceId,
        deviceId: target.deviceId,
        agentId: target.agentId,
        sessionId: target.sessionId,
      });
    }
  );
  it('does not interpret a different workspace prefix as the same ticket number', async () => {
    expect(await resolveChatRouteTarget('AGLI-2679', scope, reads())).toBeNull();
  });
  it('does not open missing tasks or missing chat bindings', async () => {
    const api = reads();
    api.findTasks.mockResolvedValue([]);
    expect(await resolveChatRouteTarget(task.id, scope, api)).toBeNull();
    api.findTasks.mockResolvedValue([{ ...task, chatTarget: undefined }]);
    expect(await resolveChatRouteTarget(task.id, scope, api)).toBeNull();
  });
  it('isolates both task and target workspace', async () => {
    const api = reads();
    api.findTasks.mockResolvedValue([{ ...task, workspaceId: 'workspace-b' }]);
    expect(await resolveChatRouteTarget(task.id, scope, api)).toBeNull();
    api.findTasks.mockResolvedValue([
      { ...task, chatTarget: { ...target, workspaceId: 'workspace-b' } },
    ]);
    expect(await resolveChatRouteTarget(task.id, scope, api)).toBeNull();
  });
  it.each([null, { ...target, sessionId: 123 }, { ...target, deviceId: ' ' }])(
    'rejects malformed navigation-summary bindings', async chatTarget => {
      const readSession = jest.fn(async () => false);
      const findTasks = jest.fn(async () => [{ ...task, chatTarget }]);
      expect(await resolveChatRouteTarget(task.id, scope, { readSession, findTasks })).toBeNull();
      expect(readSession).toHaveBeenCalledTimes(1);
    }
  );
  it('does not retry unauthorized session reads as task lookups', async () => {
    const api = reads();
    api.readSession.mockRejectedValue(Object.assign(new Error('Denied'), { status: 403 }));
    await expect(resolveChatRouteTarget(task.id, scope, api)).rejects.toThrow('Denied');
    expect(api.findTasks).not.toHaveBeenCalled();
  });
  it('requires authorization for the original bound chat', async () => {
    const api = reads();
    api.readSession.mockResolvedValue(false);
    expect(await resolveChatRouteTarget(task.ticketId!, scope, api)).toBeNull();
  });
  it('resolves repeat reloads and independent navigation without cached target reuse', async () => {
    const api = reads();
    expect(await resolveChatRouteTarget(task.id, scope, api)).toEqual(target);
    expect(await resolveChatRouteTarget(task.ticketId!, scope, api)).toEqual(target);
    expect(await resolveChatRouteTarget('OTHER-9999', scope, api)).toBeNull();
  });
});
