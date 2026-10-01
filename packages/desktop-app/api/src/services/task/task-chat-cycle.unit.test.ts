import 'reflect-metadata';
import { TaskService } from './task-service';

describe('task chat planning cycle', () => {
  const sequence = {
    tool: {
      id: 'chat',
      type: 'call-tool',
      config: {
        toolId: 'p1_chat',
        agentId: 'manager',
        arguments: { action: 'send_message', message: 'Continue work' },
      },
    },
  };
  const task = (overrides = {}) => ({
    id: 'existing',
    name: 'Task',
    status: 'paused',
    trigger: [],
    sequence,
    ticketId: 'AGLI-1',
    ticketNumber: 1,
    workspaceId: 'workspace',
    chatSessionId: 'chat',
    ...overrides,
  });
  const setup = (source: any, existing: any = null) => {
    const service = Object.create(TaskService.prototype) as any;
    service.getTask = jest.fn(async () => source);
    service.resolveTaskBySessionId = jest.fn(async () => existing);
    service.storageManager = { put: jest.fn(async () => undefined) };
    service.clearTaskListCache = jest.fn();
    service.assignTaskTicketFields = jest.fn(async (value: any) => ({
      ...value,
      ticketId: 'AGLI-1',
      ticketNumber: 1,
    }));
    service.createDefaultSequence = jest.fn(() => sequence);
    return service;
  };
  const params = { sessionId: 'chat', agentId: 'manager', workspaceId: 'workspace' };
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 8, 30, 10));
  });
  afterEach(() => jest.useRealTimers());

  it('leaves opening in Backlog and assigns the first persisted turn without changing a pause', async () => {
    const source = task();
    const service = setup(source);
    await service.ensureTaskForChatSession({ ...params, taskId: source.id });
    expect(service.storageManager.put).not.toHaveBeenCalled();
    await service.ensureTaskForChatSession({
      ...params,
      taskId: source.id,
      startedByUserTurn: true,
    });
    const saved = service.storageManager.put.mock.calls[0][2];
    expect(saved.cycleStartDate).toBe('2026-09-28');
    expect(saved.status).toBe('paused');
    expect(saved.sequence).toEqual(sequence);
  });
  it.each([{ kind: 'project' }, { cycleStartDate: '2026-09-21' }])(
    'preserves a Project or an existing explicit cycle: %j',
    async overrides => {
      const source = task(overrides);
      const service = setup(source);
      await service.ensureTaskForChatSession({
        ...params,
        taskId: source.id,
        startedByUserTurn: true,
      });
      expect(service.storageManager.put).not.toHaveBeenCalled();
    }
  );
  it('assigns an existing session task and a newly started task', async () => {
    for (const existing of [task(), null]) {
      const service = setup(null, existing);
      await service.ensureTaskForChatSession({ ...params, startedByUserTurn: true });
      expect(service.storageManager.put.mock.calls[0][2].cycleStartDate).toBe('2026-09-28');
    }
  });
});
