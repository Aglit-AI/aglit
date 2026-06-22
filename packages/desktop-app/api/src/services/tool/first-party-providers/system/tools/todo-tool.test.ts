/// <reference types="jest" />

import { TodoTool } from './todo-tool';

describe('TodoTool', () => {
  it('normalizes object-shaped add items with text or content fields', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const addedItems = [
      { id: 'todo-1', content: 'Find source', status: 'pending', type: 'todo' },
      { id: 'todo-2', content: 'Patch handler', status: 'pending', type: 'todo' },
    ];

    const todoService = {
      addTodos: jest.fn().mockResolvedValue({ addedItems, allItems: addedItems }),
      list: jest.fn().mockResolvedValue(addedItems),
      getSummary: jest.fn().mockResolvedValue({
        pending: 2,
        inProgress: 0,
        completed: 0,
        cancelled: 0,
      }),
    } as any;

    const chatHistoryService = {
      getConversationById: jest.fn(),
    } as any;

    const tool = new TodoTool(todoService, chatHistoryService);
    const result = await tool.execute(
      {
        action: 'add',
        items: [{ text: 'Find source' }, { content: 'Patch handler' }],
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(todoService.addTodos).toHaveBeenCalledWith(agentId, sessionId, [
      'Find source',
      'Patch handler',
    ]);
  });

  it('accepts complete as an alias for mark_done', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';

    const todoService = {
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Do the thing',
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Do the thing',
        status: 'completed',
        type: 'todo',
      }),
    } as any;

    const chatHistoryService = {
      getConversationById: jest.fn(),
    } as any;

    const tool = new TodoTool(todoService, chatHistoryService);
    const result = await tool.execute(
      {
        action: 'complete',
        todoId,
        userCompleted: true,
        notes: 'done',
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(todoService.markTodoDone).toHaveBeenCalledWith(
      agentId,
      sessionId,
      todoId,
      expect.objectContaining({
        toolName: 'user_action',
      }),
      'done'
    );
  });

  it('rejects using an executing tool execution as completion proof', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';
    const toolExecutionId = 'tool-1';

    const todoService = {
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Do the thing',
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn(),
    } as any;

    const chatHistoryService = {
      getConversationById: jest.fn().mockResolvedValue({
        id: sessionId,
        toolExecutions: [
          {
            id: toolExecutionId,
            toolName: 'p1_terminal',
            displayName: 'Terminal',
            timestamp: new Date('2026-02-09T00:00:00.000Z'),
            isError: false,
            result: 'PENDING_EXECUTION',
            metadata: { isExecuting: true },
            toolExecutionContext: { status: 'executing' },
          },
        ],
      }),
    } as any;

    const tool = new TodoTool(todoService, chatHistoryService);

    const result = await tool.execute(
      { action: 'mark_done', todoId, toolExecutionId } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(true);
    expect((result.content as any[])?.[0]?.type).toBe('text');
    expect(String((result.content as any[])?.[0]?.text)).toMatch(
      /still executing|pending approval/i
    );
    expect(todoService.markTodoDone).not.toHaveBeenCalled();
  });

  it('rejects cancellation when reason is only transient tool instability', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';

    const todoService = {
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Do the thing',
        status: 'pending',
        type: 'todo',
      }),
      markCancelled: jest.fn(),
    } as any;

    const chatHistoryService = {
      getConversationById: jest.fn(),
    } as any;

    const tool = new TodoTool(todoService, chatHistoryService);
    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId,
        cancelledType: 'other',
        cancelledReason: 'Tool execution is still pending and the pipeline is unstable',
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(true);
    expect(String((result.content as any[])?.[0]?.text)).toMatch(/cannot cancel this todo/i);
    expect(todoService.markCancelled).not.toHaveBeenCalled();
  });
});
