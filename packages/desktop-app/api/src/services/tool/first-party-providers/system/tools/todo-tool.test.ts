/// <reference types="jest" />

import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import sharp from 'sharp';
import { closeApprovalNotificationCaptureBrowser } from '../../../../agent/approval-notification-preview';
import * as approvalPreview from '../../../../agent/approval-notification-preview';

jest.mock('../../../../chat/assistant-message-delivery', () => ({
  deliverAssistantTimelineMessage: jest.fn(() => ({ id: 'todo-completion-card' })),
}));

Object.assign(globalThis, {
  ReadableStream,
  WritableStream,
  TransformStream,
  MessageChannel,
  MessagePort,
});

import { PathManager } from '../../../../../utils/path-manager';
import { deliverAssistantTimelineMessage } from '../../../../chat/assistant-message-delivery';
import {
  isFocusedPreviewCrop,
  isTerminalProofAsset,
  requiresFocusedPreviewCrop,
  requiresRenderedProductProof,
  requiresTimeVaryingVideoProof,
  TodoTool,
} from './todo-tool';

const completedProofHistory = (assetUri: string, toolName = 'p1_browser') =>
  ({
    getConversationById: jest.fn().mockResolvedValue({
      toolExecutions: [
        {
          id: 'proof-execution',
          toolName,
          timestamp: new Date('2099-01-01T00:00:00.000Z'),
          isError: false,
          ...(toolName === 'p1_terminal' ? { input: { action: 'snapshot' } } : {}),
          metadata: { sessionAssetUri: assetUri },
          toolExecutionContext: { status: 'completed' },
        },
      ],
    }),
  }) as any;

describe('TodoTool', () => {
  afterAll(async () => {
    await closeApprovalNotificationCaptureBrowser();
  });

  it('uses media from a completed tool execution as todo proof and notification image', async () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-todo-execution-'));
    const imagePath = path.join(sessionPath, 'browser', 'result.png');
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    await sharp({ create: { width: 80, height: 60, channels: 3, background: '#33aa77' } })
      .png()
      .toFile(imagePath);
    const imageUri = '/session-assets/agent-test/session-test/browser/result.png';
    const item = {
      id: 'todo-execution',
      content: 'Verify the browser result',
      status: 'pending',
      type: 'todo',
      createdAt: new Date(Date.now() - 10_000),
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
      getItem: jest.fn().mockResolvedValue(item),
      list: jest.fn().mockResolvedValue([]),
      getSummary: jest.fn().mockResolvedValue({ total: 1, pending: 0, completed: 1 }),
      markTodoDone: jest.fn().mockImplementation(async (_a, _s, _id, proof) => ({
        ...item,
        status: 'completed',
        proof,
      })),
    };
    const history = {
      getConversationById: jest.fn().mockResolvedValue({
        toolExecutions: [
          {
            id: 'browser-proof-execution',
            toolName: 'p1_browser',
            timestamp: new Date(),
            isError: false,
            result: { screenshotPath: imageUri },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    };
    const notify = jest.fn();
    const reviewer = jest.fn().mockResolvedValue({
      verdict: 'pass',
      reason: 'Visible result',
      missingEvidence: [],
    });
    try {
      const tool = new TodoTool(todoService as any, history as any, reviewer, undefined, notify);
      const result = await tool.execute(
        {
          action: 'mark_done',
          todoId: item.id,
          completionSummary: 'Inspected the finished browser result.',
          proof: { toolExecutionId: 'browser-proof-execution' },
        } as any,
        { agentId: 'agent-test', sessionId: 'session-test', id: 'mark-done' } as any
      );
      expect(result.isError).not.toBe(true);
      const proof = todoService.markTodoDone.mock.calls[0][3];
      expect(proof).toMatchObject({
        id: 'browser-proof-execution',
        toolName: 'p1_browser',
        assetUri: imageUri,
        thumbnailAssetUri: imageUri,
      });
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ imageUrl: imageUri }));
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('rejects a tool execution without visual media for a visual todo', async () => {
    const item = {
      id: 'todo-visual',
      content: 'Verify the mobile layout',
      status: 'pending',
      type: 'todo',
      createdAt: new Date(Date.now() - 10_000),
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(os.tmpdir()),
      getItem: jest.fn().mockResolvedValue(item),
      markTodoDone: jest.fn(),
    };
    const history = {
      getConversationById: jest.fn().mockResolvedValue({
        toolExecutions: [
          {
            id: 'text-only-execution',
            toolName: 'p1_terminal',
            timestamp: new Date(),
            isError: false,
            result: { output: 'Tests passed' },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    };
    const tool = new TodoTool(todoService as any, history as any);
    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId: item.id,
        completionSummary: 'Tests passed.',
        proof: { toolExecutionId: 'text-only-execution' },
      } as any,
      { agentId: 'agent-test', sessionId: 'session-test', id: 'mark-done' } as any
    );
    expect(result.isError).toBe(true);
    expect(todoService.markTodoDone).not.toHaveBeenCalled();
  });

  it('rejects a header-only execution instead of turning it into proof', async () => {
    const item = {
      id: 'todo-empty-result',
      content: 'Inspect the audit result',
      status: 'pending',
      type: 'todo',
      createdAt: new Date(Date.now() - 10_000),
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(os.tmpdir()),
      getItem: jest.fn().mockResolvedValue(item),
      markTodoDone: jest.fn(),
    };
    const history = {
      getConversationById: jest.fn().mockResolvedValue({
        toolExecutions: [
          {
            id: 'empty-execution',
            toolName: 'p1_employee',
            timestamp: new Date(),
            isError: false,
            result: null,
            metadata: { toolReason: 'Verify provider progress' },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    };
    const tool = new TodoTool(todoService as any, history as any);
    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId: item.id,
        completionSummary: 'Reviewed.',
        proof: { toolExecutionId: 'empty-execution' },
      } as any,
      { agentId: 'agent-test', sessionId: 'session-test', id: 'mark-done' } as any
    );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('no result to preview');
    expect(todoService.markTodoDone).not.toHaveBeenCalled();
  });

  it('rejects an audited task completion update as source proof', async () => {
    const item = {
      id: 'todo-task-receipt',
      content: 'Review the source patch',
      status: 'pending',
      type: 'todo',
      createdAt: new Date(Date.now() - 10_000),
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(os.tmpdir()),
      getItem: jest.fn().mockResolvedValue(item),
      markTodoDone: jest.fn(),
    };
    const history = {
      getConversationById: jest.fn().mockResolvedValue({
        toolExecutions: [
          {
            id: 'task-completion-update',
            toolName: 'p1_task',
            timestamp: new Date(),
            arguments: { action: 'update', status: 'completed' },
            isError: false,
            result: { task: { name: 'Reviewed source patch', status: 'completed' } },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    };
    const capture = jest.spyOn(approvalPreview, 'captureToolPreviewImage');
    try {
      const tool = new TodoTool(todoService as any, history as any);
      const result = await tool.execute(
        {
          action: 'mark_done',
          todoId: item.id,
          completionSummary: 'Reviewed source patch.',
          proof: { toolExecutionId: 'task-completion-update' },
        } as any,
        { agentId: 'agent-test', sessionId: 'session-test', id: 'mark-done' } as any
      );
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain('Completion receipts and task status');
      expect(todoService.markTodoDone).not.toHaveBeenCalled();
      expect(capture).not.toHaveBeenCalled();
    } finally {
      capture.mockRestore();
    }
  });

  it.each(['get', 'get_run'])(
    'accepts a read-only task %s execution as source proof',
    async action => {
      const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-task-read-proof-'));
      const capture = jest
        .spyOn(approvalPreview, 'captureToolPreviewImage')
        .mockImplementation(async (_input, outputPath) => {
          fs.mkdirSync(path.dirname(outputPath), { recursive: true });
          await sharp({ create: { width: 390, height: 120, channels: 3, background: '#ffffff' } })
            .png()
            .toFile(outputPath);
          return true;
        });
      const item = {
        id: 'todo-task-read',
        content: 'Review the task result',
        status: 'pending',
        type: 'todo',
        createdAt: new Date(Date.now() - 10_000),
      };
      const todoService = {
        getSessionPath: jest.fn().mockReturnValue(sessionPath),
        getItem: jest.fn().mockResolvedValue(item),
        list: jest.fn().mockResolvedValue([]),
        getSummary: jest.fn().mockResolvedValue({ total: 1, pending: 0, completed: 1 }),
        markTodoDone: jest.fn().mockImplementation(async (_agent, _session, _id, proof) => ({
          ...item,
          status: 'completed',
          proof,
        })),
      };
      const history = {
        getConversationById: jest.fn().mockResolvedValue({
          toolExecutions: [
            {
              id: 'task-read-execution',
              toolName: 'p1_task',
              timestamp: new Date(),
              arguments: { action, taskId: 'task-1' },
              isError: false,
              result: { task: { name: 'Reviewed task', status: 'active' } },
              toolExecutionContext: { status: 'completed' },
            },
          ],
        }),
      };
      const reviewer = jest
        .fn()
        .mockResolvedValue({ verdict: 'pass', reason: 'Observed task state' });
      const notify = jest.fn();
      try {
        const tool = new TodoTool(todoService as any, history as any, reviewer, undefined, notify);
        const result = await tool.execute(
          {
            action: 'mark_done',
            todoId: item.id,
            completionSummary: 'Inspected the task result.',
            proof: { toolExecutionId: 'task-read-execution' },
          } as any,
          { agentId: 'agent-test', sessionId: 'session-test', id: 'mark-done' } as any
        );
        expect(result.isError).not.toBe(true);
        expect(todoService.markTodoDone.mock.calls[0][3]).toMatchObject({
          id: 'task-read-execution',
          toolName: 'p1_task',
        });
        expect(capture).toHaveBeenCalledWith(
          expect.objectContaining({
            execution: expect.objectContaining({
              result: { task: { name: 'Reviewed task', status: 'active' } },
            }),
          }),
          expect.any(String)
        );
      } finally {
        capture.mockRestore();
        fs.rmSync(sessionPath, { recursive: true, force: true });
      }
    }
  );

  it('renders a nonvisual tool execution as the todo notification image', async () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-todo-preview-proof-'));
    const capture = jest
      .spyOn(approvalPreview, 'captureToolPreviewImage')
      .mockImplementation(async (_input, outputPath) => {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        await sharp({ create: { width: 390, height: 120, channels: 3, background: '#ffffff' } })
          .png()
          .toFile(outputPath);
        return true;
      });
    const item = {
      id: 'todo-test-result',
      content: 'Run focused checks',
      status: 'pending',
      type: 'todo',
      createdAt: new Date(Date.now() - 10_000),
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
      getItem: jest.fn().mockResolvedValue(item),
      list: jest.fn().mockResolvedValue([]),
      getSummary: jest.fn().mockResolvedValue({ total: 1, pending: 0, completed: 1 }),
      markTodoDone: jest.fn().mockImplementation(async (_a, _s, _id, proof) => ({
        ...item,
        status: 'completed',
        proof,
      })),
    };
    const history = {
      getConversationById: jest.fn().mockResolvedValue({
        toolExecutions: [
          {
            id: 'test-execution',
            toolName: 'p1_terminal',
            timestamp: new Date(),
            isError: false,
            arguments: { action: 'type', text: 'pnpm test' },
            result: null,
            fullToolData: { response: { _meta: { result: { output: 'PASS focused checks' } } } },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    };
    const notify = jest.fn();
    const reviewer = jest.fn().mockResolvedValue({
      verdict: 'pass',
      reason: 'Successful command result',
      missingEvidence: [],
    });
    try {
      const tool = new TodoTool(todoService as any, history as any, reviewer, undefined, notify);
      const result = await tool.execute(
        {
          action: 'mark_done',
          todoId: item.id,
          completionSummary: 'Focused checks passed.',
          proof: { toolExecutionId: 'test-execution' },
        } as any,
        { agentId: 'agent-test', sessionId: 'session-test', id: 'mark-done' } as any
      );
      expect(result.isError).not.toBe(true);
      const proof = todoService.markTodoDone.mock.calls[0][3];
      expect(proof.id).toBe('test-execution');
      expect(proof.assetUri).toContain(
        '/proofs/tool-executions/todo-todo-test-result-test-execution.png'
      );
      const imagePath = path.join(
        sessionPath,
        'proofs/tool-executions/todo-todo-test-result-test-execution.png'
      );
      expect((await sharp(imagePath).metadata()).width).toBe(390);
      expect(capture).toHaveBeenCalledWith(
        expect.objectContaining({
          phase: 'response',
          execution: expect.objectContaining({
            id: 'test-execution',
            result: { output: 'PASS focused checks' },
          }),
        }),
        imagePath
      );
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          imageUrl: proof.thumbnailAssetUri,
        })
      );
    } finally {
      capture.mockRestore();
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  }, 30_000);

  it.each(['completed', 'pending', 'cancelled'])(
    'always returns available proof for %s todos',
    async status => {
      const proof = {
        id: 'proof-1',
        toolName: 'p1_browser',
        assetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        framePath: '/session-assets/agent-test/session-test/proofs/result.png',
        mimeType: 'image/png',
        timestamp: 1,
        streamId: 'browser-stream-1',
        sourceFramePath: '/session-assets/agent-test/session-test/proofs/full-result.png',
        boundingBox: { x: 0.1, y: 0.2, width: 0.5, height: 0.5 },
      };
      const todoService = {
        list: jest.fn().mockResolvedValue([
          {
            id: 'todo-1',
            content: 'Verify result',
            status,
            type: 'todo',
            proof,
            cancelledReason: 'User cancelled obsolete work',
          },
        ]),
        getSummary: jest.fn().mockResolvedValue({
          total: 1,
          pending: status === 'pending' ? 1 : 0,
          inProgress: 0,
          completed: status === 'completed' ? 1 : 0,
          cancelled: 0,
        }),
      };
      const tool = new TodoTool(todoService as any, {} as any);
      const result = await tool.execute({ action: 'view' }, {
        agentId: 'agent-test',
        sessionId: 'session-test',
        id: 'view-proof',
      } as any);
      expect(result.isError).toBe(false);
      expect((result._meta?.result as any).items[0].proof).toMatchObject(proof);
      expect(result.structuredContent).toMatchObject({
        action: 'view',
        success: true,
        items: [{ proof }],
        summary: { total: 1 },
        canFinalize: status !== 'pending',
      });
      expect(((result.content as any[])[0] as any).text).toContain(proof.framePath);
      if (status === 'cancelled')
        expect(((result.content as any[])[0] as any).text).toContain(
          'User cancelled obsolete work'
        );
    }
  );

  it('requires rendered product proof for fullscreen and other visible UI outcomes', () => {
    expect(requiresRenderedProductProof('Verify committed fullscreen fix')).toBe(true);
    expect(requiresRenderedProductProof('Run the regression unit tests')).toBe(false);
  });

  it('requires a screen recording for flicker and other time-varying visual outcomes', () => {
    expect(requiresTimeVaryingVideoProof('Reproduce timestamp flicker')).toBe(true);
    expect(requiresTimeVaryingVideoProof('Record reconnect jump')).toBe(true);
    expect(requiresTimeVaryingVideoProof('Verify committed fullscreen fix')).toBe(false);
  });

  it('recognizes canonical terminal screenshot assets', () => {
    expect(
      isTerminalProofAsset(
        '/session-assets/sessions/task-1/proofs/terminal-snapshot-proof.png',
        '/tmp/session/proofs/terminal-snapshot-proof.png'
      )
    ).toBe(true);
    expect(
      isTerminalProofAsset(
        '/session-assets/sessions/task-1/browsers/1/screenshots/fixed-ui.png',
        '/tmp/session/browsers/1/screenshots/fixed-ui.png'
      )
    ).toBe(false);
  });

  it('requires a materially focused crop for metadata and preview outcomes', () => {
    expect(requiresFocusedPreviewCrop('Implement metadata preview fixes')).toBe(true);
    expect(isFocusedPreviewCrop()).toBe(false);
    expect(isFocusedPreviewCrop({ x: 0.65, y: 0.1, width: 0.3, height: 0.8 })).toBe(true);
    expect(isFocusedPreviewCrop({ x: 0, y: 0, width: 1, height: 1 })).toBe(false);
  });

  it('returns the canonical add shape for string items', async () => {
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
        items: ['Find source', 'Patch handler'],
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(todoService.addTodos).toHaveBeenCalledWith(agentId, sessionId, [
      'Find source',
      'Patch handler',
    ]);
    expect((result as any)._meta.result).toEqual(
      expect.objectContaining({
        addedCount: 2,
        addedItems: [
          { id: 'todo-1', content: 'Find source' },
          { id: 'todo-2', content: 'Patch handler' },
        ],
        summary: expect.objectContaining({ total: 2, pending: 2 }),
      })
    );
  });

  it('rejects hidden object-shaped add aliases', async () => {
    const todoService = { addTodos: jest.fn() } as any;
    const tool = new TodoTool(todoService, {} as any);
    const result = await tool.execute(
      { action: 'add', items: [{ text: 'Find source' }] } as any,
      { agentId: 'agent-test', sessionId: 'session-test', id: 'exec-object-add' } as any
    );

    expect(result.isError).toBe(true);
    expect(todoService.addTodos).not.toHaveBeenCalled();
  });

  it('rejects completion without a completion summary', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';

    const todoService = {
      getSessionPath: jest
        .fn()
        .mockReturnValue(path.join(os.tmpdir(), 'aglit-missing-todo-proof-session')),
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
        action: 'mark_done',
        todoId,
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(true);
    expect(String((result.content as any[])?.[0]?.text)).toMatch(/completionSummary is required/i);
    expect(todoService.markTodoDone).not.toHaveBeenCalled();
  });

  it('completes nonvisual work without media proof and delivers its summary', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';

    const todoService = {
      getSessionPath: jest
        .fn()
        .mockReturnValue(path.join(os.tmpdir(), 'aglit-missing-todo-proof-session')),
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Close the owned review terminal',
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Close the owned review terminal',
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
        action: 'mark_done',
        todoId,
        completionSummary: 'Closed the owned review terminal and verified it exited.',
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).not.toBe(true);
    expect(todoService.markTodoDone).toHaveBeenCalledWith(
      agentId,
      sessionId,
      todoId,
      undefined,
      'Closed the owned review terminal and verified it exited.',
      undefined
    );
    expect(deliverAssistantTimelineMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        content:
          '✅ Close the owned review terminal\nClosed the owned review terminal and verified it exited.',
        proof: undefined,
      })
    );
    expect(chatHistoryService.getConversationById).not.toHaveBeenCalled();
  });

  it.each(['reviewed', 'not-viewed', 'changed', 'image-no-record', 'missing'])(
    'handles absolute file evidence: %s',
    async scenario => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-file-todo-'));
      const sessionPath = path.join(root, 'session');
      const image = scenario === 'image-no-record';
      const source = path.join(root, image ? 'preview.png' : 'test-output.txt');
      if (image) {
        await sharp({ create: { width: 80, height: 40, channels: 3, background: '#e5efff' } })
          .png()
          .toFile(source);
      } else {
        fs.writeFileSync(source, 'Verified attachment retries: one message, one file.\n');
      }
      const originalBytes = fs.readFileSync(source);
      if (scenario === 'missing') fs.unlinkSync(source);
      const reviewedAt = Date.now() + 1000;
      if (scenario === 'changed')
        fs.utimesSync(source, new Date(reviewedAt + 1000), new Date(reviewedAt + 1000));
      const todo = {
        id: 'todo-file',
        content: 'Review iPhone preview source',
        status: 'pending',
        createdAt: new Date(),
        type: 'todo',
      };
      const todoService = {
        getSessionPath: jest.fn().mockReturnValue(sessionPath),
        getItem: jest.fn().mockResolvedValue(todo),
        list: jest.fn().mockResolvedValue([]),
        getSummary: jest.fn().mockResolvedValue({ total: 1, pending: 0, completed: 1 }),
        markTodoDone: jest.fn().mockImplementation(async (_a, _s, _id, proof) => ({
          ...todo,
          status: 'completed',
          proof,
        })),
      };
      const history = {
        getConversationById: jest.fn().mockResolvedValue({
          toolExecutions:
            scenario === 'not-viewed'
              ? []
              : [
                  {
                    id: 'view-file',
                    toolName: 'p1_file',
                    timestamp: new Date(reviewedAt),
                    isError: false,
                    input: { action: 'view', file_path: source },
                    toolExecutionContext: { status: 'completed' },
                  },
                ],
        }),
      };
      const captureText = image
        ? undefined
        : jest
            .spyOn(approvalPreview, 'captureFileTextProofImage')
            .mockImplementation(async input => {
              expect(fs.readFileSync(input.sourcePath, 'utf8')).toContain(
                'Verified attachment retries: one message, one file.'
              );
              fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
              await sharp(
                Buffer.from(
                  '<svg xmlns="http://www.w3.org/2000/svg" width="780" height="120"><rect width="780" height="120" fill="white"/><text x="24" y="70" font-size="20">Verified attachment retries: one message, one file.</text></svg>'
                )
              )
                .png()
                .toFile(input.outputPath);
              return true;
            });
      const reviewer = jest.fn();
      const notify = jest.fn();
      const tool = new TodoTool(todoService as any, history as any, reviewer, undefined, notify);
      try {
        const result = await tool.execute(
          {
            action: 'mark_done',
            todoId: todo.id,
            completionSummary: 'Reviewed the attachment receipt summary.',
            proof: { filePath: source },
          } as any,
          { agentId: 'agent-test', sessionId: 'session-test', id: 'complete-file' } as any
        );
        if (scenario === 'missing') {
          expect(result.isError).toBe(true);
          expect(todoService.markTodoDone).not.toHaveBeenCalled();
          expect(history.getConversationById).not.toHaveBeenCalled();
          expect(notify).not.toHaveBeenCalled();
          return;
        }
        expect(result.isError).not.toBe(true);
        const proof = todoService.markTodoDone.mock.calls[0][3];
        expect(proof.toolName).toBe(image ? 'visual_proof' : 'file_review');
        expect(proof.description).toContain(source);
        expect(proof.thumbnailAssetUri).toMatch(image ? /preview\.png$/ : /file-preview-.*\.png$/);
        const localAsset = path.join(
          sessionPath,
          decodeURIComponent(proof.assetUri.split('/session-test/')[1])
        );
        expect(fs.readFileSync(localAsset)).toEqual(fs.readFileSync(source));
        const thumbnailPath = path.join(
          sessionPath,
          decodeURIComponent(proof.thumbnailAssetUri.split('/session-test/')[1])
        );
        expect((await sharp(thumbnailPath).metadata()).width).toBe(image ? 80 : 780);
        expect(notify).toHaveBeenCalledWith(
          expect.objectContaining({ assetUri: proof.assetUri, imageUrl: proof.thumbnailAssetUri })
        );
        if (process.env.AGLIT_CAPTURE_NOTIFICATION_PAYLOAD === '1') {
          console.info('Completed todo notification media:', {
            assetUri: notify.mock.calls[0][0].assetUri,
            imageUrl: notify.mock.calls[0][0].imageUrl,
          });
        }
        expect(reviewer).not.toHaveBeenCalled();
        expect(history.getConversationById).not.toHaveBeenCalled();
        fs.writeFileSync(source, 'Changed after attachment');
        expect(fs.readFileSync(localAsset)).toEqual(originalBytes);
      } finally {
        captureText?.mockRestore();
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it('rejects a proof image that does not exist in the active session', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';
    const toolExecutionId = 'tool-1';
    const todoService = {
      getSessionPath: jest
        .fn()
        .mockReturnValue(path.join(os.tmpdir(), 'aglit-missing-todo-proof-session')),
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
      {
        action: 'mark_done',
        todoId,
        proof: {
          imageAssetUri: `/session-assets/${agentId}/${sessionId}/proofs/pending.png`,
        },
        completionSummary: 'Checked the completed visual result.',
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(true);
    expect((result.content as any[])?.[0]?.type).toBe('text');
    expect(String((result.content as any[])?.[0]?.text)).toMatch(
      /missing or outside this session/i
    );
    expect(todoService.markTodoDone).not.toHaveBeenCalled();
  });

  it('notifies when a todo is marked done with proof', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';
    const toolExecutionId = 'tool-1';
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-todo-image-proof-'));
    const proofPath = path.join(sessionPath, 'browser', 'tab-1', 'proof.png');
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(proofPath);
    const completedTodo = {
      id: todoId,
      content: 'Verify the mobile stream proof',
      status: 'completed',
      type: 'todo',
    };

    const lifecycle: string[] = [];
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: completedTodo.content,
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn().mockImplementation(async () => {
        lifecycle.push('persisted');
        return completedTodo;
      }),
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
    const proofVerification = {
      verdict: 'pass' as const,
      reason: 'The inspected proof directly demonstrates the completed item.',
      missingEvidence: [],
      verifierSessionId: 'proof-verifier-todo-test',
    };
    const reviewTodoCompletionProof = jest.fn().mockImplementation(async () => {
      lifecycle.push('reviewed');
      return proofVerification;
    });
    (deliverAssistantTimelineMessage as jest.Mock).mockImplementationOnce(() => {
      lifecycle.push('timeline');
      return { id: 'todo-completion-card' };
    });
    const notifyTodoCompleted = jest.fn().mockImplementation(async () => {
      lifecycle.push('notified');
    });

    const tool = new TodoTool(
      todoService,
      chatHistoryService,
      reviewTodoCompletionProof as any,
      undefined,
      notifyTodoCompleted as any
    );
    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId,
        proof: {
          imageAssetUri: '/session-assets/agent-test/session-test/browser/tab-1/proof.png',
          caption: 'Mobile stream is visible',
        },
        completionSummary: 'Verified the mobile stream is visible and stable.',
        notes: 'Proof checked',
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(lifecycle).toEqual(['reviewed', 'persisted', 'timeline', 'notified']);
    expect(reviewTodoCompletionProof).toHaveBeenCalledWith({
      agentId,
      sessionId,
      todoId,
      todoContent: completedTodo.content,
      completionSummary: 'Verified the mobile stream is visible and stable.',
      assetUri: '/session-assets/agent-test/session-test/browser/tab-1/proof.png',
      mimeType: 'image/png',
      thumbnailAssetUri: '/session-assets/agent-test/session-test/browser/tab-1/proof.png',
      imageUrl: '/session-assets/agent-test/session-test/browser/tab-1/proof.png',
    });
    expect(notifyTodoCompleted).toHaveBeenCalledTimes(1);
    fs.rmSync(sessionPath, { recursive: true, force: true });
  });

  it('does not emit timeline or notification when completion persistence fails', async () => {
    const pendingTodo = {
      id: 'todo-persist-failure',
      content: 'Verify durable completion',
      status: 'pending',
      type: 'todo',
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue('/tmp/session-persist-failure'),
      getItem: jest.fn().mockResolvedValue(pendingTodo),
      markTodoDone: jest.fn().mockRejectedValue(new Error('persistence unavailable')),
    } as any;
    const reviewTodoCompletionProof = jest
      .fn()
      .mockResolvedValue({ verdict: 'pass', reason: 'Accepted.', missingEvidence: [] });
    const notifyTodoCompleted = jest.fn();
    const tool = new TodoTool(
      todoService,
      {} as any,
      reviewTodoCompletionProof as any,
      undefined,
      notifyTodoCompleted as any
    );
    jest.spyOn(tool as any, 'resolveProof').mockResolvedValue({
      proof: {
        id: 'proof-persist-failure',
        toolName: 'p1_browser',
        timestamp: Date.now(),
        assetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        framePath: '/session-assets/agent-test/session-test/proofs/result.png',
        thumbnailAssetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        mimeType: 'image/png',
      },
    });
    (deliverAssistantTimelineMessage as jest.Mock).mockClear();

    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId: pendingTodo.id,
        proof: { assetUri: '/session-assets/agent-test/session-test/proofs/result.png' },
        completionSummary: 'Verified durable completion.',
      } as any,
      { agentId: 'agent-test', sessionId: 'session-test', id: 'exec-persist-failure' } as any
    );

    expect(result.isError).toBe(true);
    expect(todoService.markTodoDone).toHaveBeenCalledTimes(1);
    expect(deliverAssistantTimelineMessage).not.toHaveBeenCalled();
    expect(notifyTodoCompleted).not.toHaveBeenCalled();
    expect(await todoService.getItem()).toEqual(expect.objectContaining({ status: 'pending' }));
  });

  it('reopens the todo and suppresses notification when timeline delivery fails', async () => {
    const completedTodo = {
      id: 'todo-timeline-failure',
      content: 'Verify completion timeline',
      status: 'completed',
      type: 'todo',
      completedAt: '2026-09-22T00:00:00.000Z',
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue('/tmp/session-timeline-failure'),
      getItem: jest.fn().mockResolvedValue({ ...completedTodo, status: 'pending' }),
      markTodoDone: jest.fn().mockResolvedValue(completedTodo),
      reopenTodo: jest.fn().mockResolvedValue({ ...completedTodo, status: 'pending' }),
      list: jest.fn().mockResolvedValue([completedTodo]),
      getSummary: jest.fn().mockResolvedValue({
        total: 1,
        pending: 0,
        inProgress: 0,
        completed: 1,
        cancelled: 0,
      }),
    } as any;
    const reviewTodoCompletionProof = jest
      .fn()
      .mockResolvedValue({ verdict: 'pass', reason: 'Accepted.', missingEvidence: [] });
    const notifyTodoCompleted = jest.fn();
    const tool = new TodoTool(
      todoService,
      {} as any,
      reviewTodoCompletionProof as any,
      undefined,
      notifyTodoCompleted as any
    );
    jest.spyOn(tool as any, 'resolveProof').mockResolvedValue({
      proof: {
        id: 'proof-timeline-failure',
        toolName: 'p1_browser',
        timestamp: Date.now(),
        assetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        framePath: '/session-assets/agent-test/session-test/proofs/result.png',
        thumbnailAssetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        mimeType: 'image/png',
      },
    });
    (deliverAssistantTimelineMessage as jest.Mock).mockClear();
    (deliverAssistantTimelineMessage as jest.Mock).mockReturnValueOnce(null);

    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId: completedTodo.id,
        proof: { assetUri: '/session-assets/agent-test/session-test/proofs/result.png' },
        completionSummary: 'Verified completion timeline.',
      } as any,
      { agentId: 'agent-test', sessionId: 'session-test', id: 'exec-timeline-failure' } as any
    );

    expect(result.isError).toBe(true);
    expect(todoService.reopenTodo).toHaveBeenCalledWith(
      'agent-test',
      'session-test',
      completedTodo.id,
      'Completion timeline delivery failed before notification.',
      completedTodo.completedAt
    );
    expect(notifyTodoCompleted).not.toHaveBeenCalled();
    expect((deliverAssistantTimelineMessage as jest.Mock).mock.results[0]?.value).toBeNull();
    expect((await todoService.reopenTodo.mock.results[0].value).status).toBe('pending');
  });

  it('returns durable success without retrying side effects when notification delivery fails', async () => {
    const completedTodo = {
      id: 'todo-notification-failure',
      content: 'Verify notification failure handling',
      status: 'completed',
      type: 'todo',
      completedAt: '2026-09-22T00:00:00.000Z',
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue('/tmp/session-notification-failure'),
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
    const reviewTodoCompletionProof = jest
      .fn()
      .mockResolvedValue({ verdict: 'pass', reason: 'Accepted.', missingEvidence: [] });
    const notifyTodoCompleted = jest.fn().mockRejectedValue(new Error('push unavailable'));
    const tool = new TodoTool(
      todoService,
      {} as any,
      reviewTodoCompletionProof as any,
      undefined,
      notifyTodoCompleted as any
    );
    jest.spyOn(tool as any, 'resolveProof').mockResolvedValue({
      proof: {
        id: 'proof-notification-failure',
        toolName: 'p1_browser',
        timestamp: Date.now(),
        assetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        framePath: '/session-assets/agent-test/session-test/proofs/result.png',
        thumbnailAssetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        mimeType: 'image/png',
      },
    });
    (deliverAssistantTimelineMessage as jest.Mock).mockClear();
    (deliverAssistantTimelineMessage as jest.Mock).mockReturnValueOnce({
      id: 'todo-completion-card',
    });

    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId: completedTodo.id,
        proof: { assetUri: '/session-assets/agent-test/session-test/proofs/result.png' },
        completionSummary: 'Verified notification failure handling.',
      } as any,
      { agentId: 'agent-test', sessionId: 'session-test', id: 'exec-notification-failure' } as any
    );

    expect(result.isError).toBe(false);
    expect(todoService.markTodoDone).toHaveBeenCalledTimes(1);
    expect(deliverAssistantTimelineMessage).toHaveBeenCalledTimes(1);
    expect(notifyTodoCompleted).toHaveBeenCalledTimes(1);
    expect((result as any)._meta.result.status).toBe('completed');
  });

  it('keeps a todo pending when proof review is not accepted', async () => {
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue('/tmp/session-proof-review'),
      getItem: jest.fn().mockResolvedValue({
        id: 'todo-review',
        content: 'Verify the visible result',
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn(),
    } as any;
    const notifyTodoCompleted = jest.fn().mockResolvedValue({
      verdict: 'inconclusive',
      reason: 'The submitted image does not show the completed result.',
      missingEvidence: ['A fresh product screenshot'],
    });
    const tool = new TodoTool(todoService, {} as any, notifyTodoCompleted as any);
    jest.spyOn(tool as any, 'resolveProof').mockResolvedValue({
      proof: {
        id: 'proof-review',
        toolName: 'p1_browser',
        timestamp: Date.now(),
        assetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        framePath: '/session-assets/agent-test/session-test/proofs/result.png',
        thumbnailAssetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        mimeType: 'image/png',
      },
    });

    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId: 'todo-review',
        proof: {
          assetUri: '/session-assets/agent-test/session-test/proofs/result.png',
          mimeType: 'image/png',
        },
        completionSummary: 'The visible result is complete.',
      } as any,
      { agentId: 'agent-test', sessionId: 'session-test', id: 'exec-review' } as any
    );

    expect(result.isError).toBe(true);
    expect(String((result.content as any[])?.[0]?.text)).toContain('inconclusive');
    expect(todoService.markTodoDone).not.toHaveBeenCalled();
  });

  it.each([
    ['the review callback is missing', undefined],
    ['the review callback returns no verdict', jest.fn().mockResolvedValue(undefined)],
  ])('fails closed before persistence when %s', async (_name, notifyTodoCompleted) => {
    const pendingTodo = {
      id: 'todo-review-unavailable',
      content: 'Verify the visible result',
      status: 'pending',
      type: 'todo',
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue('/tmp/session-proof-review-unavailable'),
      getItem: jest.fn().mockResolvedValue(pendingTodo),
      markTodoDone: jest.fn(),
    } as any;
    const tool = new TodoTool(todoService, {} as any, notifyTodoCompleted as any);
    jest.spyOn(tool as any, 'resolveProof').mockResolvedValue({
      proof: {
        id: 'proof-review-unavailable',
        toolName: 'p1_browser',
        timestamp: Date.now(),
        assetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        framePath: '/session-assets/agent-test/session-test/proofs/result.png',
        thumbnailAssetUri: '/session-assets/agent-test/session-test/proofs/result.png',
        mimeType: 'image/png',
      },
    });

    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId: pendingTodo.id,
        proof: {
          assetUri: '/session-assets/agent-test/session-test/proofs/result.png',
          mimeType: 'image/png',
        },
        completionSummary: 'The visible result is complete.',
      } as any,
      { agentId: 'agent-test', sessionId: 'session-test', id: 'exec-review-unavailable' } as any
    );

    expect(result.isError).toBe(true);
    expect(String((result.content as any[])?.[0]?.text)).toContain('error');
    expect(todoService.markTodoDone).not.toHaveBeenCalled();
    expect(await todoService.getItem()).toEqual(expect.objectContaining({ status: 'pending' }));
  });

  it.each([0, 40])(
    'uses an audited terminal snapshot after %i newer tool executions',
    async newerTools => {
      const agentId = 'agent-test';
      const sessionId = 'session-terminal-proof';
      const todoId = 'todo-terminal';
      const toolExecutionId = 'terminal-tool-1';
      const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-todo-terminal-proof-'));
      const terminalAssetPath = path.join(sessionPath, 'terminal-assets', 'proof.png');
      fs.mkdirSync(path.dirname(terminalAssetPath), { recursive: true });
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(terminalAssetPath);
      const proofImageAssetUri = `/session-assets/${agentId}/${sessionId}/terminal-assets/proof.png`;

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
              // The persisted audit request uses request.arguments, while the
              // timeline need not retain action or a proof URI in metadata.
              arguments: {},
              result: 'Captured terminal proof snapshot',
              metadata: {},
              fullToolData: {
                request: { toolName: 'p1_terminal', arguments: { action: 'snapshot' } },
                response: {
                  content: [
                    { type: 'text', text: 'Captured terminal proof snapshot' },
                    { type: 'resource_link', uri: proofImageAssetUri },
                  ],
                },
              },
              toolExecutionContext: { status: 'completed' },
            },
          ],
        }),
      } as any;
      if (newerTools) {
        chatHistoryService.getConversationById.mockResolvedValueOnce({
          toolExecutions: Array.from({ length: newerTools }, (_, index) => ({
            id: 'unrelated-' + index,
            toolName: 'p1_file',
            timestamp: new Date(),
            isError: false,
            result: 'Unrelated later work',
            toolExecutionContext: { status: 'completed' },
          })),
          sessionContext: { hasOlderToolExecutions: true, nextToolExecutionOffset: newerTools },
        });
      }
      const notifyTodoCompleted = jest
        .fn()
        .mockResolvedValue({ verdict: 'pass', reason: 'Accepted.', missingEvidence: [] });

      try {
        const tool = new TodoTool(todoService, chatHistoryService, notifyTodoCompleted as any);
        const result = await tool.execute(
          {
            action: 'mark_done',
            todoId,
            proof: { imageAssetUri: proofImageAssetUri },
            completionSummary: 'Captured the terminal output as an image proof.',
          } as any,
          { agentId, sessionId, id: 'exec-terminal' } as any
        );

        expect(result.isError).toBe(false);
        expect(chatHistoryService.getConversationById).toHaveBeenLastCalledWith(
          sessionId,
          agentId,
          expect.objectContaining({ toolExecutionLimit: 40, toolExecutionOffset: newerTools })
        );
        expect(notifyTodoCompleted).toHaveBeenCalledWith(
          expect.objectContaining({
            imageUrl: proofImageAssetUri,
          })
        );
      } finally {
        fs.rmSync(sessionPath, { recursive: true, force: true });
      }
    }
  );

  it('rejects a still image as proof for a flicker todo', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-flicker-proof';
    const todoId = 'todo-flicker';
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-flicker-proof-'));
    const proofPath = path.join(sessionPath, 'proofs', 'still.png');
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(proofPath);
    const imageAssetUri = `/session-assets/${agentId}/${sessionId}/proofs/still.png`;
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Reproduce timestamp flicker',
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn(),
    } as any;

    try {
      const tool = new TodoTool(todoService, completedProofHistory(imageAssetUri));
      const result = await tool.execute(
        {
          action: 'mark_done',
          todoId,
          proof: { imageAssetUri },
          completionSummary: 'The timestamps look stable in this screenshot.',
        } as any,
        { agentId, sessionId, id: 'exec-flicker-still' } as any
      );

      expect(result.isError).toBe(true);
      expect((result.content as Array<{ text?: string }>)[0]).toEqual(
        expect.objectContaining({
          text: expect.stringContaining('primary proof must be a screen recording'),
        })
      );
      expect(todoService.markTodoDone).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('rejects terminal test output as proof for a fullscreen UI fix', async () => {
    const agentId = 'aglit-agle-agent';
    const sessionId = 'session-fullscreen-proof';
    const todoId = 'todo-fullscreen';
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-fullscreen-proof-'));
    const proofPath = path.join(sessionPath, 'proofs', 'terminal-snapshot-tests.png');
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    await sharp({ create: { width: 80, height: 40, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(proofPath);
    const imageAssetUri = `/session-assets/${agentId}/${sessionId}/proofs/terminal-snapshot-tests.png`;
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Verify committed fullscreen fix',
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn(),
    } as any;

    try {
      const tool = new TodoTool(todoService, completedProofHistory(imageAssetUri, 'p1_terminal'));
      const result = await tool.execute(
        {
          action: 'mark_done',
          todoId,
          proof: { imageAssetUri },
          completionSummary: 'The fullscreen regression suite passed 31/31.',
        } as any,
        { agentId, sessionId, id: 'exec-fullscreen' } as any
      );

      expect(result.isError).toBe(true);
      expect((result.content as Array<{ text?: string }>)[0]).toEqual(
        expect.objectContaining({
          text: expect.stringContaining('terminal output or test results cannot be'),
        })
      );
      expect(todoService.markTodoDone).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('uses a nested p1_iphone session asset as rich notification proof', async () => {
    const agentId = 'aglit-agle-agent';
    const sessionId = 'session-iphone';
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-iphone-proof-'));
    const proofPath = path.join(tempDir, 'iphone-proof.png');
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(proofPath);
    const proofImageAssetUri = `/session-assets/${agentId}/${sessionId}/iphone-proof.png`;
    const completedTodo = {
      id: 'todo-iphone',
      content: 'Verify rich iPhone notification',
      status: 'completed',
      type: 'todo',
    };
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(tempDir),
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
            id: 'iphone-proof',
            toolName: 'p1_iphone',
            presentation: { displayName: 'iPhone' },
            timestamp: new Date('2099-01-01T00:00:00.000Z'),
            isError: false,
            fullToolData: {
              response: {
                _meta: {
                  result: { action: 'screenshot', sessionAssetUri: proofImageAssetUri },
                },
              },
            },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    } as any;
    const notifyTodoCompleted = jest
      .fn()
      .mockResolvedValue({ verdict: 'pass', reason: 'Accepted.', missingEvidence: [] });
    const tool = new TodoTool(todoService, chatHistoryService, notifyTodoCompleted as any);

    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId: 'todo-iphone',
        proof: { imageAssetUri: proofImageAssetUri },
        completionSummary: 'Verified the updated iPhone interface visually.',
      } as any,
      { agentId, sessionId, id: 'exec-iphone' } as any
    );

    expect(result.isError).toBe(false);
    expect(notifyTodoCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        imageUrl: expect.stringMatching(
          /^\/session-assets\/aglit-agle-agent\/session-iphone\/iphone-proof\.png$/
        ),
      })
    );
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('persists the exact image asset from a completed audited producer execution', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';
    const wrapperExecutionId = 'wrapper-1';
    const proofExecutionId = 'browser-proof-1';
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-wrapper-proof-'));
    const proofPath = path.join(sessionPath, 'browser', 'tab-1', 'proof.png');
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(proofPath);
    const proofImageAssetUri = '/session-assets/agent-test/session-test/browser/tab-1/proof.png';
    const completedTodo = {
      id: todoId,
      content: 'Verify browser proof',
      status: 'completed',
      type: 'todo',
    };

    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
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
              sessionAssetUri: proofImageAssetUri,
            },
            toolExecutionContext: { status: 'completed' },
          },
        ],
      }),
    } as any;
    const notifyTodoCompleted = jest
      .fn()
      .mockResolvedValue({ verdict: 'pass', reason: 'Accepted.', missingEvidence: [] });
    const tool = new TodoTool(todoService, chatHistoryService, notifyTodoCompleted as any);
    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId,
        proof: { imageAssetUri: proofImageAssetUri },
        completionSummary: 'Verified the browser result using the exact scoped image.',
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );
    expect(result.isError).toBe(false);
    expect(todoService.markTodoDone).toHaveBeenCalledWith(
      agentId,
      sessionId,
      todoId,
      expect.objectContaining({
        id: proofImageAssetUri,
        toolName: 'visual_proof',
      }),
      'Verified the browser result using the exact scoped image.',
      undefined
    );
    expect(notifyTodoCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        completionSummary: 'Verified the browser result using the exact scoped image.',
      })
    );
    fs.rmSync(sessionPath, { recursive: true, force: true });
  });

  it.each([
    ['missing producer execution', []],
    [
      'non-completed producer execution',
      [
        {
          id: 'browser-proof-pending',
          toolName: 'p1_browser',
          timestamp: new Date(),
          isError: false,
          metadata: {
            sessionAssetUri: '/session-assets/agent-test/session-test/browser/tab-1/proof.png',
          },
          toolExecutionContext: { status: 'running' },
        },
      ],
    ],
  ])('keeps proof pending for %s', async (_name, toolExecutions) => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-missing-proof-execution-'));
    const proofPath = path.join(sessionPath, 'browser', 'tab-1', 'proof.png');
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(proofPath);
    const proofAssetUri = '/session-assets/agent-test/session-test/browser/tab-1/proof.png';
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
      getItem: jest.fn().mockResolvedValue({
        id: 'todo-proof-execution',
        content: 'Verify audited proof execution',
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn(),
    } as any;
    const chatHistoryService = {
      getConversationById: jest.fn().mockResolvedValue({ id: 'session-test', toolExecutions }),
    } as any;
    const notifyTodoCompleted = jest
      .fn()
      .mockResolvedValue({ verdict: 'pass', reason: 'Accepted.', missingEvidence: [] });
    const tool = new TodoTool(todoService, chatHistoryService, notifyTodoCompleted as any);

    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId: 'todo-proof-execution',
        proof: { imageAssetUri: proofAssetUri },
        completionSummary: 'Verified the audited browser result.',
      } as any,
      { agentId: 'agent-test', sessionId: 'session-test', id: 'exec-proof-execution' } as any
    );

    expect(result.isError).toBe(true);
    expect(todoService.markTodoDone).not.toHaveBeenCalled();
    expect(notifyTodoCompleted).not.toHaveBeenCalled();
    expect(await todoService.getItem()).toEqual(expect.objectContaining({ status: 'pending' }));
    fs.rmSync(sessionPath, { recursive: true, force: true });
  });

  it.each([
    ['stale proof', 'stale'],
    ['reused proof', 'reused'],
    ['wrong agent/session proof', 'wrong-scope'],
    ['uninspected proof', 'uninspected'],
  ])('rejects %s without persistence, card, or notification', async (_name, scenario) => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-proof-denial-'));
    const proofPath = path.join(sessionPath, 'browser', 'tab-1', 'proof.png');
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(proofPath);
    const scopedAssetUri = '/session-assets/agent-test/session-test/browser/tab-1/proof.png';
    const requestedAssetUri =
      scenario === 'wrong-scope'
        ? '/session-assets/other-agent/other-session/browser/tab-1/proof.png'
        : scopedAssetUri;
    const pendingTodo = {
      id: `todo-${scenario}`,
      content: 'Verify proof denial',
      status: 'pending',
      type: 'todo',
      createdAt: '2026-09-22T00:00:01.000Z',
    };
    const toolExecutions =
      scenario === 'uninspected' || scenario === 'wrong-scope'
        ? []
        : [
            {
              id: `proof-${scenario}`,
              toolName: 'p1_browser',
              timestamp:
                scenario === 'stale'
                  ? new Date('2026-09-22T00:00:00.000Z')
                  : new Date('2026-09-22T00:00:02.000Z'),
              isError: false,
              metadata: { sessionAssetUri: scopedAssetUri },
              toolExecutionContext: { status: 'completed' },
            },
          ];
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
      getItem: jest.fn().mockResolvedValue(pendingTodo),
      markTodoDone: jest.fn(),
      list: jest.fn().mockResolvedValue(
        scenario === 'reused'
          ? [
              {
                id: 'completed-other-todo',
                content: 'Other completed todo',
                status: 'completed',
                type: 'todo',
                proof: { assetUri: scopedAssetUri },
              },
            ]
          : [pendingTodo]
      ),
    } as any;
    const reviewer = jest
      .fn()
      .mockResolvedValue({ verdict: 'pass', reason: 'Accepted.', missingEvidence: [] });
    const notifier = jest.fn();
    const tool = new TodoTool(
      todoService,
      { getConversationById: jest.fn().mockResolvedValue({ toolExecutions }) } as any,
      reviewer as any,
      undefined,
      notifier as any
    );
    (deliverAssistantTimelineMessage as jest.Mock).mockClear();

    const result = await tool.execute(
      {
        action: 'mark_done',
        todoId: pendingTodo.id,
        proof: { assetUri: requestedAssetUri },
        completionSummary: 'Verified proof denial.',
      } as any,
      { agentId: 'agent-test', sessionId: 'session-test', id: `exec-${scenario}` } as any
    );

    expect(result.isError).toBe(true);
    expect(todoService.markTodoDone).not.toHaveBeenCalled();
    expect(deliverAssistantTimelineMessage).not.toHaveBeenCalled();
    expect(notifier).not.toHaveBeenCalled();
    expect(await todoService.getItem()).toEqual(expect.objectContaining({ status: 'pending' }));
    fs.rmSync(sessionPath, { recursive: true, force: true });
  });

  it('preserves an agent-scoped proof when matching bytes also exist in global storage', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-test';
    const todoId = 'todo-1';
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-global-proof-'));
    const sessionPath = path.join(userDataPath, 'sessions', sessionId);
    const relativeProofPath = path.join('browser', 'tab-1', 'proof.png');
    const proofPath = path.join(sessionPath, relativeProofPath);
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(proofPath);
    const legacyAgentScopedUri = '/session-assets/agent-test/session-test/browser/tab-1/proof.png';

    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Verify global proof routing',
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn().mockImplementation(async (_agentId, _sessionId, _todoId, proof) => ({
        id: todoId,
        content: 'Verify global proof routing',
        status: 'completed',
        type: 'todo',
        proof,
      })),
      list: jest.fn().mockResolvedValue([]),
      getSummary: jest.fn().mockResolvedValue({
        total: 1,
        pending: 0,
        inProgress: 0,
        completed: 1,
        cancelled: 0,
      }),
    } as any;
    const notifyTodoCompleted = jest
      .fn()
      .mockResolvedValue({ verdict: 'pass', reason: 'Accepted.', missingEvidence: [] });
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userDataPath);

    try {
      const tool = new TodoTool(
        todoService,
        completedProofHistory(legacyAgentScopedUri),
        notifyTodoCompleted as any
      );
      const result = await tool.execute(
        {
          action: 'mark_done',
          todoId,
          proof: { imageAssetUri: legacyAgentScopedUri },
          completionSummary: 'Verified the exact global-session proof image.',
        } as any,
        { agentId, sessionId, id: 'exec-1' } as any
      );

      expect(result.isError).toBe(false);
      expect(todoService.markTodoDone).toHaveBeenCalledWith(
        agentId,
        sessionId,
        todoId,
        expect.objectContaining({ framePath: legacyAgentScopedUri }),
        'Verified the exact global-session proof image.',
        undefined
      );
      expect(notifyTodoCompleted).toHaveBeenCalledWith(
        expect.objectContaining({ imageUrl: legacyAgentScopedUri })
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(userDataPath, { recursive: true, force: true });
    }
  });

  it('rejects an explicitly global proof when todo state lives in a split agent session', async () => {
    const agentId = 'agent-test';
    const sessionId = 'split-session-test';
    const todoId = 'todo-split-session';
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-split-proof-'));
    const agentSessionPath = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId);
    const relativeProofPath = path.join('proofs', 'backend-result.png');
    const proofPath = path.join(userDataPath, 'sessions', sessionId, relativeProofPath);
    fs.mkdirSync(agentSessionPath, { recursive: true });
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(proofPath);
    const proofImageAssetUri = `/session-assets/sessions/${sessionId}/proofs/backend-result.png`;
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(agentSessionPath),
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Record backend validation',
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn().mockImplementation(async (_agentId, _sessionId, _todoId, proof) => ({
        id: todoId,
        content: 'Record backend validation',
        status: 'completed',
        type: 'todo',
        proof,
      })),
      list: jest.fn().mockResolvedValue([]),
      getSummary: jest.fn().mockResolvedValue({
        total: 1,
        pending: 0,
        inProgress: 0,
        completed: 1,
        cancelled: 0,
      }),
    } as any;
    const proofVerification = {
      verdict: 'pass' as const,
      reason: 'The inspected proof directly demonstrates the completed item.',
      missingEvidence: [],
      verifierSessionId: 'proof-verifier-split-session',
    };
    const notifyTodoCompleted = jest.fn().mockResolvedValue(proofVerification);
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userDataPath);

    try {
      const tool = new TodoTool(todoService, {} as any, notifyTodoCompleted as any);
      const result = await tool.execute(
        {
          action: 'mark_done',
          todoId,
          proof: { imageAssetUri: proofImageAssetUri },
          completionSummary: 'Captured the exact backend result.',
        } as any,
        { agentId, sessionId, id: 'exec-split-session' } as any
      );

      expect(result.isError).toBe(true);
      expect((result.content as any[])[0].text).toContain('Shared /session-assets/sessions/...');
      expect(todoService.markTodoDone).not.toHaveBeenCalled();
      expect(notifyTodoCompleted).not.toHaveBeenCalled();
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(userDataPath, { recursive: true, force: true });
    }
  });

  it('keeps the todo pending when the pre-completion reviewer fails to run', async () => {
    const agentId = 'agent-test';
    const sessionId = 'session-rejected-proof';
    const todoId = 'todo-rejected-proof';
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-rejected-proof-'));
    const proofPath = path.join(sessionPath, 'proof.png');
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(proofPath);
    const proofImageAssetUri = `/session-assets/${agentId}/${sessionId}/proof.png`;
    const todoService = {
      getSessionPath: jest.fn().mockReturnValue(sessionPath),
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Verify the completed dialog',
        status: 'pending',
        type: 'todo',
      }),
      markTodoDone: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Verify the completed dialog',
        status: 'completed',
        type: 'todo',
      }),
      list: jest.fn().mockResolvedValue([]),
      getSummary: jest.fn().mockResolvedValue({
        total: 1,
        pending: 0,
        inProgress: 0,
        completed: 1,
        cancelled: 0,
      }),
    } as any;
    const notifyTodoCompleted = jest
      .fn()
      .mockRejectedValue(new Error('A screen recording is required for this workflow.'));

    try {
      const tool = new TodoTool(
        todoService,
        completedProofHistory(proofImageAssetUri),
        notifyTodoCompleted as any
      );
      const result = await tool.execute(
        {
          action: 'mark_done',
          todoId,
          proof: { imageAssetUri: proofImageAssetUri },
          completionSummary: 'Verified the completed dialog.',
        } as any,
        { agentId, sessionId, id: 'exec-rejected-proof' } as any
      );

      expect(result.isError).toBe(true);
      expect(todoService.markTodoDone).not.toHaveBeenCalled();
      expect(notifyTodoCompleted).toHaveBeenCalled();
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it.each(['completed', 'pending'])(
    'does not persist a %s status when the verifier returns an error',
    async persistedStatus => {
      const agentId = 'agent-test';
      const sessionId = 'session-rejected-proof';
      const todoId = 'todo-rejected-proof';
      const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-rejected-proof-'));
      const proofPath = path.join(sessionPath, 'proof.png');
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(proofPath);
      const proofImageAssetUri = `/session-assets/${agentId}/${sessionId}/proof.png`;
      const todoService = {
        getSessionPath: jest.fn().mockReturnValue(sessionPath),
        getItem: jest.fn().mockResolvedValue({
          id: todoId,
          content: 'Verify the completed dialog',
          status: 'pending',
          type: 'todo',
        }),
        markTodoDone: jest.fn().mockResolvedValue({
          id: todoId,
          content: 'Verify the completed dialog',
          status: 'completed',
          type: 'todo',
        }),
        list: jest.fn().mockResolvedValue([]),
        getSummary: jest.fn().mockResolvedValue({
          total: 1,
          pending: 0,
          inProgress: 0,
          completed: 1,
          cancelled: 0,
        }),
      } as any;
      const notifyTodoCompleted = jest.fn().mockImplementation(async () => {
        todoService.getItem.mockResolvedValue({
          id: todoId,
          content: 'Verify the completed dialog',
          status: persistedStatus,
          type: 'todo',
        });
        return { verdict: 'error', reason: 'Tool runtime unavailable.', missingEvidence: [] };
      });

      try {
        const tool = new TodoTool(
          todoService,
          completedProofHistory(proofImageAssetUri),
          notifyTodoCompleted as any
        );
        const result = await tool.execute(
          {
            action: 'mark_done',
            todoId,
            proof: { imageAssetUri: proofImageAssetUri },
            completionSummary: 'Verified the completed dialog.',
          } as any,
          { agentId, sessionId, id: 'exec-rejected-proof' } as any
        );

        expect(result.isError).toBe(true);
        const text = (result.content as any[]).map(item => item.text || '').join(' ');
        expect(text).toContain('Todo proof was not accepted');
        expect(todoService.markTodoDone).not.toHaveBeenCalled();
        expect(notifyTodoCompleted).toHaveBeenCalled();
      } finally {
        fs.rmSync(sessionPath, { recursive: true, force: true });
      }
    }
  );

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
        cancelledReason:
          'Blocked by macOS TCC screen recording permission; desktop tool cannot capture.',
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );
    expect(result.isError).toBe(true);
    expect(String((result.content as any[])?.[0]?.text)).toMatch(
      /repairable runtime\/deploy\/tool blocker/i
    );
    expect(todoService.markCancelled).not.toHaveBeenCalled();
  });
  it('rejects cancellation when the session agent temporarily fails to resolve', async () => {
    const agentId = 'aglit-agle-agent';
    const sessionId = 'session-test';
    const todoId = 'todo-1';
    const todoService = {
      getItem: jest.fn().mockResolvedValue({
        id: todoId,
        content: 'Preserve tool reason cards',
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
        cancelledReason:
          "The session's bound agent is not registered, so the task endpoint cannot process this record.",
      } as any,
      { agentId, sessionId, id: 'exec-1' } as any
    );
    expect(result.isError).toBe(true);
    expect(String((result.content as any[])?.[0]?.text)).toMatch(
      /repairable runtime\/deploy\/tool blocker/i
    );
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
      todoId,
      todoContent: cancelledTodo.content,
      cancelledReason: cancelledTodo.cancelledReason,
      cancelledType: cancelledTodo.cancelledType,
    });
  });
});
