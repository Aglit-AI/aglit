/// <reference types="jest" />

import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
      list: jest.fn().mockResolvedValue([]),
      getSummary: jest.fn().mockResolvedValue({
        total: 0,
        pending: 0,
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

  it('notifies when a todo is marked done with proof', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';
    const toolExecutionId = 'tool-1';
    const completedTodo = {
      id: todoId,
      content: 'Verify the mobile stream proof',
      status: 'completed',
      type: 'todo',
    };

    const todoService = {
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: completedTodo.content,
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn().mockResolvedValue(completedTodo),
      list: jest.fn().mockResolvedValue([completedTodo]),
      getSummary: jest.fn().mockResolvedValue({
        total: 1,
        pending: 0,
        inProgress: 0,
        completed: 1,
        cancelled: 0,
      }),
    } as any;

    const chatHistoryService = {
      getConversationById: jest.fn().mockResolvedValue({
        id: sessionId,
        toolExecutions: [
          {
            id: toolExecutionId,
            toolName: 'p1_browser',
            presentation: { displayName: 'Browser' },
            timestamp: new Date('2026-02-09T00:00:00.000Z'),
            isError: false,
            result: 'Captured proof',
            metadata: {
              sessionAssetUri: '/session-assets/agent-test/session-test/browser/tab-1/proof.png',
            },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    } as any;
    const notifyTodoCompleted = jest.fn().mockResolvedValue(undefined);

    const tool = new TodoTool(todoService, chatHistoryService, notifyTodoCompleted as any);
    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId,
        toolExecutionId,
        notes: 'Proof checked',
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(notifyTodoCompleted).toHaveBeenCalledWith({
      agentId,
      sessionId,
      todoContent: completedTodo.content,
      proofLabel: 'Tool: Browser (tool-1)',
      imageUrl: '/session-assets/agent-test/session-test/browser/tab-1/proof.png',
    });
  });

  it('converts a terminal proof asset to PNG before sending the iPhone notification', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-terminal-proof';
    const todoId = 'todo-terminal';
    const toolExecutionId = 'terminal-tool-1';
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-todo-terminal-proof-'));
    const terminalAssetPath = path.join(sessionPath, 'terminal-assets', 'proof.ansi');
    fs.mkdirSync(path.dirname(terminalAssetPath), { recursive: true });
    fs.writeFileSync(terminalAssetPath, '\u001b[32mvalidation passed\u001b[0m\n');

    const completedTodo = {
      id: todoId,
      content: 'Validate notification proof',
      status: 'completed',
      type: 'todo',
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
      getItem: jest.fn().mockResolvedValue({ ...completedTodo, status: 'pending' }),
      markTodoDone: jest.fn().mockResolvedValue(completedTodo),
      list: jest.fn().mockResolvedValue([completedTodo]),
      getSummary: jest.fn().mockResolvedValue({
        total: 1,
        pending: 0,
        inProgress: 0,
        completed: 1,
        cancelled: 0,
      }),
    } as any;
    const chatHistoryService = {
      getConversationById: jest.fn().mockResolvedValue({
        id: sessionId,
        toolExecutions: [
          {
            id: toolExecutionId,
            toolName: 'p1_terminal',
            presentation: { displayName: 'Terminal' },
            timestamp: new Date(),
            isError: false,
            metadata: {
              sessionAssetUri: `/session-assets/${agentId}/${sessionId}/terminal-assets/proof.ansi`,
            },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    } as any;
    const notifyTodoCompleted = jest.fn().mockResolvedValue(undefined);

    try {
      const tool = new TodoTool(todoService, chatHistoryService, notifyTodoCompleted as any);
      const result = await tool.execute(
        { action: 'mark_done', todoId, toolExecutionId } as any,
        { agentId, sessionId, id: 'exec-terminal' } as any
      );

      expect(result.isError).toBe(false);
      expect(notifyTodoCompleted).toHaveBeenCalledWith(
        expect.objectContaining({
          imageUrl: expect.stringMatching(
            /^\/session-assets\/agent-test\/session-terminal-proof\/proofs\/non-image-proof-[a-f0-9]+\.png$/
          ),
        })
      );
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('uses nested p1_iphone outputPath as rich notification proof', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-iphone-proof-'));
    const proofPath = path.join(tempDir, 'iphone-proof.png');
    fs.writeFileSync(proofPath, 'proof');
    const completedTodo = {
      id: 'todo-iphone',
      content: 'Verify rich iPhone notification',
      status: 'completed',
      type: 'todo',
    };
    const todoService = {
      getItem: jest.fn().mockResolvedValue({ ...completedTodo, status: 'pending' }),
      markTodoDone: jest.fn().mockResolvedValue(completedTodo),
      list: jest.fn().mockResolvedValue([completedTodo]),
      getSummary: jest.fn().mockResolvedValue({
        total: 1,
        pending: 0,
        inProgress: 0,
        completed: 1,
        cancelled: 0,
      }),
    } as any;
    const chatHistoryService = {
      getConversationById: jest.fn().mockResolvedValue({
        id: 'session-iphone',
        toolExecutions: [
          {
            id: 'iphone-proof',
            toolName: 'p1_iphone',
            presentation: { displayName: 'iPhone' },
            isError: false,
            fullToolData: {
              response: {
                _meta: {
                  result: { action: 'screenshot', outputPath: proofPath },
                },
              },
            },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    } as any;
    const notifyTodoCompleted = jest.fn().mockResolvedValue(undefined);
    const tool = new TodoTool(todoService, chatHistoryService, notifyTodoCompleted as any);

    const result = await tool.execute(
      { action: 'mark_done', todoId: 'todo-iphone', toolExecutionId: 'iphone-proof' } as any,
      { agentId: 'aglit-agle-agent', sessionId: 'session-iphone', id: 'exec-iphone' } as any
    );

    expect(result.isError).toBe(false);
    expect(notifyTodoCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        imageUrl: expect.stringMatching(
          /^\/session-assets\/aglit-agle-agent\/session-iphone\/assets\/notifications\/todo-proof-\d+\.png$/
        ),
      })
    );
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('resolves wrapper proof execution ids to the underlying completed execution', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';
    const wrapperExecutionId = 'wrapper-1';
    const proofExecutionId = 'browser-proof-1';
    const completedTodo = {
      id: todoId,
      content: 'Verify browser proof',
      status: 'completed',
      type: 'todo',
    };

    const todoService = {
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: completedTodo.content,
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn().mockResolvedValue(completedTodo),
      list: jest.fn().mockResolvedValue([completedTodo]),
      getSummary: jest.fn().mockResolvedValue({
        total: 1,
        pending: 0,
        inProgress: 0,
        completed: 1,
        cancelled: 0,
      }),
    } as any;

    const chatHistoryService = {
      getConversationById: jest.fn().mockResolvedValue({
        id: sessionId,
        toolExecutions: [
          {
            id: wrapperExecutionId,
            toolName: 'p1_system',
            presentation: { displayName: 'View Tool Result' },
            timestamp: new Date('2026-02-09T00:00:01.000Z'),
            isError: false,
            result: { responsePayload: { toolExecutionId: proofExecutionId } },
            metadata: { toolExecutionId: proofExecutionId },
            toolExecutionContext: { status: 'completed' },
          },
          {
            id: proofExecutionId,
            toolName: 'p1_browser',
            presentation: { displayName: 'Browser' },
            timestamp: new Date('2026-02-09T00:00:00.000Z'),
            isError: false,
            result: 'Captured proof',
            metadata: {
              sessionAssetUri: '/session-assets/agent-test/session-test/browser/tab-1/proof.png',
            },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    } as any;
    const notifyTodoCompleted = jest.fn().mockResolvedValue(undefined);

    const tool = new TodoTool(todoService, chatHistoryService, notifyTodoCompleted as any);
    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId,
        toolExecutionId: wrapperExecutionId,
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(todoService.markTodoDone).toHaveBeenCalledWith(
      agentId,
      sessionId,
      todoId,
      expect.objectContaining({
        id: proofExecutionId,
        toolName: 'p1_browser',
      }),
      undefined
    );
    expect(notifyTodoCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        proofLabel: 'Tool: Browser (browser-proof-1)',
      })
    );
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

  it('rejects cancellation for repairable production validation blockers', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';

    const todoService = {
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'P0 production validation: verify managed macOS desktop stream',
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
        cancelledType: 'not_possible',
        cancelledReason: 'Blocked by macOS TCC screen recording permission; desktop tool cannot capture.',
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(true);
    expect(String((result.content as any[])?.[0]?.text)).toMatch(/repairable runtime\/deploy\/tool blocker/i);
    expect(todoService.markCancelled).not.toHaveBeenCalled();
  });

  it('rejects cancellation when reason is a placeholder', async () => {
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
        cancelledReason: 'reason placeholder',
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(true);
    expect(String((result.content as any[])?.[0]?.text)).toMatch(/placeholder or vague reason/i);
    expect(todoService.markCancelled).not.toHaveBeenCalled();
  });

  it('notifies when a todo is cancelled with a concrete reason', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';
    const cancelledTodo = {
      id: todoId,
      content: 'Verify desktop stream reconnects',
      status: 'cancelled',
      type: 'todo',
      cancelledType: 'no_longer_needed',
      cancelledReason: 'No longer needed after the upstream fix',
    };

    const todoService = {
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: cancelledTodo.content,
        status: 'pending',
        type: 'todo',
      }),
      markCancelled: jest.fn().mockResolvedValue(cancelledTodo),
      list: jest.fn().mockResolvedValue([cancelledTodo]),
      getSummary: jest.fn().mockResolvedValue({
        total: 1,
        pending: 0,
        inProgress: 0,
        completed: 0,
        cancelled: 1,
      }),
    } as any;

    const chatHistoryService = {
      getConversationById: jest.fn(),
    } as any;
    const notifyTodoCompleted = jest.fn().mockResolvedValue(undefined);
    const notifyTodoCancelled = jest.fn().mockResolvedValue(undefined);

    const tool = new TodoTool(
      todoService,
      chatHistoryService,
      notifyTodoCompleted as any,
      notifyTodoCancelled as any
    );
    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId,
        cancelledType: 'no_longer_needed',
        cancelledReason: cancelledTodo.cancelledReason,
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(notifyTodoCompleted).not.toHaveBeenCalled();
    expect(notifyTodoCancelled).toHaveBeenCalledWith({
      agentId,
      sessionId,
      todoContent: cancelledTodo.content,
      cancelledReason: cancelledTodo.cancelledReason,
      cancelledType: cancelledTodo.cancelledType,
    });
  });
});
