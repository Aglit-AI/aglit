import type { Task } from '@aglit-ai/types';
import { resolveChatTaskInput } from './chat-task-target';

const scope = { workspaceId: 'workspace', deviceId: 'device' };
const task = {
  id: 'task',
  ticketId: 'AGLI-2712',
  workspaceId: 'workspace',
  chatSessionId: 'session',
  sequence: { tool: { config: { agentId: 'agent' } } },
} as Task;

describe('chat task selectors', () => {
  it.each([{ task_id: 'task' }, { task_id: 'AGLI-2712' }, { session_id: 'task' }])(
    'resolves an existing task target %j',
    async input => {
      const read = jest.fn(async () => task);
      expect(await resolveChatTaskInput(input, scope, read)).toEqual({
        ...input,
        session_id: 'session',
        agent_id: 'agent',
      });
      expect(read).toHaveBeenCalledWith(Object.values(input)[0], 'workspace');
    }
  );
  it('keeps an ordinary session selector unchanged', async () => {
    const input = { session_id: 'ordinary-session', agent_id: 'agent' };
    expect(await resolveChatTaskInput(input, scope, async () => null)).toBe(input);
  });
  it.each([
    { task_id: 'missing' },
    { task_id: ' ' },
    { task_id: 'task', session_id: 'other-session' },
    { task_id: 'task', agent_id: 'other-agent' },
    { task_id: 'task', create_session_id: 'replacement' },
  ])('rejects unresolved or conflicting selectors %j', async input => {
    await expect(
      resolveChatTaskInput(input, scope, async id => (id === 'task' ? task : null))
    ).rejects.toThrow();
  });
  it.each([
    { ...task, workspaceId: 'other-workspace' },
    { ...task, chatSessionId: undefined },
    {
      ...task,
      delegatedExecution: {
        employeeDeviceId: 'other-device',
        sessionId: 'remote',
        employeeAgentId: 'remote-agent',
      },
    },
  ])('rejects foreign or unbound targets', async record => {
    await expect(
      resolveChatTaskInput({ task_id: 'task' }, scope, async () => record as Task)
    ).rejects.toThrow();
  });
  it('requires a workspace for explicit task selectors', async () => {
    const read = jest.fn(async () => task);
    await expect(
      resolveChatTaskInput({ task_id: 'task' }, { ...scope, workspaceId: null }, read)
    ).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
});
