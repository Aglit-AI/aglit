/// <reference types="jest" />
import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { container } from 'tsyringe';

import { PendingUserMessageService } from '../../../../chat/pending-user-message-service';
import { TaskService } from '../../../../task/task-service';
import { executeEmployeeTaskOperation } from '../../../../devices/employee-task-dispatch';

jest.mock('../../../../task/task-service', () => ({ TaskService: class TaskService {} }));
jest.mock('../../../../devices/employee-task-dispatch', () => ({
  executeEmployeeTaskOperation: jest.fn(),
}));

// Use an env var so tests can set a per-test temp userData root.
jest.mock('../../../../../utils/path-manager', () => ({
  PathManager: {
    getUserDataPath: jest.fn(() => {
      const path = require('path');
      const os = require('os');
      return (
        process.env.AGLIT_TEST_USER_DATA_PATH || path.join(os.tmpdir(), 'aglit-test-user-data')
      );
    }),
  },
}));

import { WaitTool } from './wait-tool';

describe('WaitTool', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Avoid leaking messages across tests (service stores state on globalThis).
    container.resolve(PendingUserMessageService).clearAll();
  });

  it('resolves early on user follow-up when interrupt_on_user_message is true', async () => {
    const pending = container.resolve(PendingUserMessageService);
    pending.queue('session-1', 'hello');

    const tool = new WaitTool();
    const start = Date.now();
    const result = await tool.execute({ seconds: 30, interrupt_on_user_message: true }, {
      sessionId: 'session-1',
      agentId: 'agent-1',
    } as any);

    expect(Date.now() - start).toBeLessThan(500);
    expect(result.isError).toBe(false);
    expect((result as any)._meta?.x_aglit_user_msg).toBe('hello');
    expect((result as any)._meta?.result).toMatchObject({
      statusLabel: 'New message received',
      statusDetail: 'The wait ended early so the assistant can respond.',
    });
    expect((result as any)._meta?.result?.statusDetail).not.toContain('hello');
    const firstText = (result as any).content?.[0]?.text;
    expect(typeof firstText).toBe('string');
    expect(firstText).toContain('[USER MESSAGE] hello');
  });

  it('includes authenticated agent coordination in provider-visible text', async () => {
    const pending = container.resolve(PendingUserMessageService);
    pending.queue('session-agent-message', 'Transfer the final proof into the manager session.', {
      source: 'agent_coordination',
    });

    const result = await new WaitTool().execute({ seconds: 30 }, {
      sessionId: 'session-agent-message',
      agentId: 'agent-1',
    } as any);

    expect(result.isError).toBe(false);
    expect(result._meta?.x_aglit_user_msg).toBeUndefined();
    expect(result._meta?.x_aglit_agent_messages).toEqual([
      'Transfer the final proof into the manager session.',
    ]);
    expect(result._meta?.result).toMatchObject({
      interruptedByAgentMessage: true,
      mode: 'coordination_message',
      statusLabel: 'New message received',
    });
    expect((result as any).content?.[0]).toMatchObject({ type: 'text' });
    expect((result as any).content?.[0]?.text).toContain('[INTERNAL UPDATES]');
    expect((result as any).content?.[0]?.text).toContain(
      'Transfer the final proof into the manager session.'
    );
  });

  it('describes a completed mailbox wait without exposing internal instructions', async () => {
    const pending = container.resolve(PendingUserMessageService);
    const wait = jest.spyOn(pending, 'waitForMessage').mockResolvedValueOnce(null);
    try {
      const result = await new WaitTool().execute({ seconds: 1 }, {
        sessionId: 'empty-mailbox',
        agentId: 'agent-1',
      } as any);
      expect(result._meta?.result).toMatchObject({
        statusLabel: 'No new messages',
        statusDetail: expect.stringContaining('The assistant can continue.'),
      });
    } finally {
      wait.mockRestore();
    }
  });

  it('requires a timeout and an owned child for task waits', async () => {
    const missingTimeout = await new WaitTool().execute(
      { task_id: 'child' }, { sessionId: 'parent-session', agentId: 'agent-1' } as any
    );
    expect(missingTimeout.isError).toBe(true);
    expect((missingTimeout as any).content[0].text).toContain('timeout_seconds');

    const resolve = container.resolve.bind(container);
    const spy = jest.spyOn(container, 'resolve').mockImplementation((token: any) =>
      token === TaskService
        ? ({ resolveTaskBySessionId: jest.fn().mockResolvedValue({ id: 'parent' }),
             getTask: jest.fn().mockResolvedValue({ id: 'child', parentTaskId: 'other' }) } as any)
        : resolve(token)
    );
    try {
      const unrelated = await new WaitTool().execute(
        { task_id: 'child', timeout_seconds: 1 },
        { sessionId: 'parent-session', agentId: 'agent-1' } as any
      );
      expect(unrelated.isError).toBe(true);
      expect((unrelated as any).content[0].text).toContain('child task');
    } finally {
      spy.mockRestore();
    }
  });

  it('resumes when a child task finishes', async () => {
    const resolve = container.resolve.bind(container);
    const getTask = jest.fn()
      .mockResolvedValueOnce({ id: 'child', parentTaskId: 'parent', status: 'active' })
      .mockResolvedValueOnce({ id: 'child', parentTaskId: 'parent', status: 'active' })
      .mockResolvedValueOnce({ id: 'child', parentTaskId: 'parent', status: 'completed' });
    const spy = jest.spyOn(container, 'resolve').mockImplementation((token: any) =>
      token === TaskService
        ? ({ resolveTaskBySessionId: jest.fn().mockResolvedValue({ id: 'parent' }), getTask } as any)
        : resolve(token)
    );
    const pending = resolve(PendingUserMessageService);
    const messageWait = jest.spyOn(pending, 'waitForMessage').mockResolvedValue(null);
    try {
      const result = await new WaitTool().execute(
        { task_id: 'child', timeout_seconds: 1 },
        { sessionId: 'parent-session', agentId: 'agent-1' } as any
      );
      expect(result.isError).toBe(false);
      expect(result._meta?.result).toMatchObject({
        mode: 'task', taskId: 'child', triggered: true, status: 'completed',
      });
    } finally {
      messageWait.mockRestore();
      spy.mockRestore();
    }
  });

  it('returns control without cancelling an unfinished child at its timeout', async () => {
    const resolve = container.resolve.bind(container);
    const spy = jest.spyOn(container, 'resolve').mockImplementation((token: any) =>
      token === TaskService
        ? ({ resolveTaskBySessionId: jest.fn().mockResolvedValue({ id: 'parent' }),
             getTask: jest.fn().mockResolvedValue({ id: 'child', parentTaskId: 'parent', status: 'active' }) } as any)
        : resolve(token)
    );
    const pending = resolve(PendingUserMessageService);
    const messageWait = jest.spyOn(pending, 'waitForMessage').mockImplementation(async () => {
      await new Promise(done => setTimeout(done, 20));
      return null;
    });
    try {
      const result = await new WaitTool().execute(
        { task_id: 'child', timeout_seconds: 1 },
        { sessionId: 'parent-session', agentId: 'agent-1' } as any
      );
      expect(result.isError).toBe(false);
      expect(result._meta?.result).toMatchObject({
        mode: 'task', taskId: 'child', triggered: false, timedOut: true, status: 'active',
      });
    } finally {
      messageWait.mockRestore();
      spy.mockRestore();
    }
  });

  it('resumes when an authenticated employee run finishes', async () => {
    const remote = executeEmployeeTaskOperation as jest.Mock;
    remote.mockResolvedValueOnce({ _meta: { result: { run: { status: 'running' } } } });
    remote.mockResolvedValueOnce({ _meta: { result: { run: { status: 'succeeded' } } } });
    const pending = container.resolve(PendingUserMessageService);
    const messageWait = jest.spyOn(pending, 'waitForMessage').mockResolvedValue(null);
    try {
      const result = await new WaitTool().execute(
        { task_id: 'employee-task', employee_id: 'employee-1', run_id: 'run-1', timeout_seconds: 1 },
        { id: 'wait-1', sessionId: 'parent-session', agentId: 'manager' } as any
      );
      expect(result._meta?.result).toMatchObject({
        mode: 'task', triggered: true, status: 'succeeded', employeeId: 'employee-1',
      });
      expect(remote).toHaveBeenCalledTimes(2);
    } finally {
      messageWait.mockRestore();
    }
  });

  it('waits for tool_execution_id to finish and resolves on completion', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-tool-'));
    process.env.AGLIT_TEST_USER_DATA_PATH = tmp;

    const agentId = 'agent-1';
    const sessionId = 'session-1';
    const toolExecutionId = '8c0f5614-3acf-4fea-9a8d-7b5bc2516ea2';

    const toolUseDir = path.join(tmp, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    fs.mkdirSync(toolUseDir, { recursive: true });

    const toolFilePath = path.join(toolUseDir, `2026-02-10T00-00-00Z_${toolExecutionId}.json`);
    fs.writeFileSync(
      toolFilePath,
      JSON.stringify(
        {
          request: { toolName: 'p1_terminal', arguments: { action: 'run' } },
          response: null,
          isError: false,
          timestamp: new Date().toISOString(),
          metadata: { isExecuting: true },
        },
        null,
        2
      ),
      'utf-8'
    );

    setTimeout(() => {
      fs.writeFileSync(
        toolFilePath,
        JSON.stringify(
          {
            request: { toolName: 'p1_terminal', arguments: { action: 'run' } },
            response: { content: [{ type: 'text', text: 'done' }], isError: false },
            isError: false,
            timestamp: new Date().toISOString(),
            metadata: { isExecuting: false },
          },
          null,
          2
        ),
        'utf-8'
      );
    }, 50);

    const tool = new WaitTool();
    const result = await tool.execute(
      { seconds: 2, tool_execution_id: toolExecutionId, poll_interval_ms: 25 },
      { sessionId, agentId } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.toolExecutionId).toBe(toolExecutionId);
    expect((result as any).content?.[0]?.text).toContain('status: completed');
  });

  it('resolves a tool execution wait early when a user message barges in', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-tool-barge-in-'));
    process.env.AGLIT_TEST_USER_DATA_PATH = tmp;

    const agentId = 'agent-1';
    const sessionId = 'session-barge-in';
    const toolExecutionId = 'tool-execution-barge-in';
    const toolUseDir = path.join(tmp, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    fs.mkdirSync(toolUseDir, { recursive: true });
    fs.writeFileSync(
      path.join(toolUseDir, `2026-09-21T00-00-00Z_${toolExecutionId}.json`),
      JSON.stringify({
        request: { toolName: 'p1_terminal', arguments: { action: 'type' } },
        response: null,
        isError: false,
        timestamp: new Date().toISOString(),
        metadata: { isExecuting: true },
      }),
      'utf-8'
    );

    const pending = container.resolve(PendingUserMessageService);
    setTimeout(() => pending.queue(sessionId, 'change direction'), 50);

    const start = Date.now();
    const result = await new WaitTool().execute(
      { seconds: 30, tool_execution_id: toolExecutionId, poll_interval_ms: 25 },
      { sessionId, agentId } as any
    );

    expect(Date.now() - start).toBeLessThan(500);
    expect(result.isError).toBe(false);
    expect(result._meta?.x_aglit_user_msg).toBe('change direction');
    expect(result._meta?.result).toMatchObject({
      mode: 'tool_execution',
      toolExecutionId,
      interruptedByUserMessage: true,
      statusLabel: 'New message received',
      statusDetail: 'The wait ended early so the assistant can respond.',
    });
  });

  it('resolves tool results stored in canonical global session storage', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-tool-global-session-'));
    process.env.AGLIT_TEST_USER_DATA_PATH = tmp;

    const agentId = 'agent-1';
    const sessionId = 'session-1';
    const toolExecutionId = '0dff7ad0-081e-4ce7-a514-af4e55545daf';
    const toolUseDir = path.join(tmp, 'sessions', sessionId, 'tool-use');
    fs.mkdirSync(toolUseDir, { recursive: true });
    fs.writeFileSync(
      path.join(toolUseDir, `2026-07-15T00-00-00Z_${toolExecutionId}.json`),
      JSON.stringify({
        request: { toolName: 'p1_file', arguments: { action: 'view' } },
        response: { content: [{ type: 'text', text: 'done' }], isError: false },
        isError: false,
        timestamp: new Date().toISOString(),
        metadata: { isExecuting: false },
      }),
      'utf-8'
    );

    const result = await new WaitTool().execute(
      { timeout_seconds: 2, tool_execution_id: toolExecutionId, poll_interval_ms: 25 },
      { sessionId, agentId } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.toolExecutionId).toBe(toolExecutionId);
    expect((result as any).content?.[0]?.text).toContain('status: completed');
  });

  it('waits for tool_execution_id to finish and resolves even if the tool errored', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-tool-'));
    process.env.AGLIT_TEST_USER_DATA_PATH = tmp;

    const agentId = 'agent-1';
    const sessionId = 'session-1';
    const toolExecutionId = '49f33c5e-5dbf-4a76-9e11-2e6db8f5e2a4';

    const toolUseDir = path.join(tmp, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    fs.mkdirSync(toolUseDir, { recursive: true });

    const toolFilePath = path.join(toolUseDir, `2026-02-10T00-00-01Z_${toolExecutionId}.json`);
    fs.writeFileSync(
      toolFilePath,
      JSON.stringify(
        {
          request: { toolName: 'p1_terminal', arguments: { action: 'run' } },
          response: null,
          isError: false,
          timestamp: new Date().toISOString(),
          metadata: { isExecuting: true },
        },
        null,
        2
      ),
      'utf-8'
    );

    setTimeout(() => {
      fs.writeFileSync(
        toolFilePath,
        JSON.stringify(
          {
            request: { toolName: 'p1_terminal', arguments: { action: 'run' } },
            response: { content: [{ type: 'text', text: 'boom' }], isError: true },
            isError: true,
            timestamp: new Date().toISOString(),
            metadata: { isExecuting: false },
          },
          null,
          2
        ),
        'utf-8'
      );
    }, 50);

    const tool = new WaitTool();
    const result = await tool.execute(
      { seconds: 2, tool_execution_id: toolExecutionId, poll_interval_ms: 25 },
      { sessionId, agentId } as any
    );

    // Wait succeeded (it observed completion), even though the underlying tool failed.
    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.toolExecutionId).toBe(toolExecutionId);
    expect((result as any).content?.[0]?.text).toContain('status: error');
  });

  it('does not treat a pending native approval as a finished tool result', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-tool-approval-'));
    process.env.AGLIT_TEST_USER_DATA_PATH = tmp;

    const agentId = 'agent-1';
    const sessionId = 'session-1';
    const toolExecutionId = 'pending-approval-wait-1';
    const toolUseDir = path.join(tmp, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    fs.mkdirSync(toolUseDir, { recursive: true });
    fs.writeFileSync(
      path.join(toolUseDir, `2026-08-28T00-00-00Z_${toolExecutionId}.json`),
      JSON.stringify(
        {
          request: {
            toolName: 'p1_terminal',
            arguments: {
              action: 'type',
              x_aglit_ai_approval_request: 'Approve pushing to origin/master?',
            },
          },
          response: { status: 'pending_approval', approvalRequired: true },
          content: 'PENDING_APPROVAL',
          isError: false,
          timestamp: new Date().toISOString(),
          metadata: { isExecuting: false, approvalStatus: 'pending' },
        },
        null,
        2
      ),
      'utf-8'
    );

    const result = await new WaitTool().execute(
      { seconds: 1, tool_execution_id: toolExecutionId, poll_interval_ms: 25 },
      { sessionId, agentId } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.timedOut).toBe(true);
    expect((result as any)._meta?.result?.isExecuting).toBe(true);
    expect((result as any).content?.[0]?.text).not.toContain('Tool execution finished');
    expect((result as any).content?.[0]?.text).toContain('This is not a failure');
  });

  it('treats timeout on an still-active tool_execution_id as a keep-waiting result, not a failure', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-tool-'));
    process.env.AGLIT_TEST_USER_DATA_PATH = tmp;

    const agentId = 'agent-1';
    const sessionId = 'session-1';
    const toolExecutionId = '81c46e55-1ce5-4f3f-af68-0c6bfa78f3c7';

    const toolUseDir = path.join(tmp, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    fs.mkdirSync(toolUseDir, { recursive: true });

    const toolFilePath = path.join(toolUseDir, `2026-02-10T00-00-02Z_${toolExecutionId}.json`);
    fs.writeFileSync(
      toolFilePath,
      JSON.stringify(
        {
          request: { toolName: 'p1_terminal', arguments: { action: 'open' } },
          response: null,
          isError: false,
          timestamp: new Date().toISOString(),
          metadata: { isExecuting: true },
        },
        null,
        2
      ),
      'utf-8'
    );

    const tool = new WaitTool();
    const result = await tool.execute(
      { seconds: 1, tool_execution_id: toolExecutionId, poll_interval_ms: 25 },
      { sessionId, agentId } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.toolExecutionId).toBe(toolExecutionId);
    expect((result as any)._meta?.result?.timedOut).toBe(true);
    expect((result as any)._meta?.result?.isExecuting).toBe(true);
    expect((result as any).content?.[0]?.text).toContain('This is not a failure');
    expect((result as any).content?.[0]?.text).toContain(
      'Keep waiting on the same tool_execution_id'
    );
  });

  it('keeps unknown execution status recoverable without rendering an error', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-tool-'));
    process.env.AGLIT_TEST_USER_DATA_PATH = tmp;

    const agentId = 'agent-1';
    const sessionId = 'session-1';
    const toolExecutionId = 'd6e43545-2d88-4a83-bd76-1a6a3f601909';

    const tool = new WaitTool();
    const result = await tool.execute(
      { seconds: 1, tool_execution_id: toolExecutionId, poll_interval_ms: 25 },
      { sessionId, agentId } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.executionStatusUnknown).toBe(true);
    expect((result as any)._meta?.result?.isExecuting).toBe(true);
    expect((result as any).content?.[0]?.text).toContain('Tool status is still syncing');
    expect((result as any).content?.[0]?.text).toContain('This is not a failure');
    expect((result as any).content?.[0]?.text).not.toContain('Timed out');
  });
});
