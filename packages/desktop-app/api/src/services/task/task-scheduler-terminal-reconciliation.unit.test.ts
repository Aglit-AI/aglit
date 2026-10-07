import 'reflect-metadata';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { isCompletedTaskRunOwnedBySession, TaskSchedulerService } =
  require('./task-scheduler-service') as typeof import('./task-scheduler-service');

describe('task scheduler terminal reconciliation', () => {
  it.each(['response_intent', 'responseIntent'])('reads %s reply intent from an audited timeline', key => {
    const timeline = require('../chat/session-timeline-log');
    const read = jest.spyOn(timeline, 'readRecentSessionTimelineEntries').mockReturnValue([
      { role: 'tool', tool_name: 'p1_system', timestamp: '2026-10-01T00:01:00.000Z',
        arguments: { action: 'respond_to_user', [key]: 'reply' }, content: 'Waiting.' },
    ]);
    try {
      const state = (TaskSchedulerService.prototype as any).readTaskRunUserHandoffState.call(
        { getTaskRunSessionIds: () => ['session'], getTaskRunSessionPaths: () => ['/test-session'] },
        { startedAt: '2026-10-01T00:00:00.000Z' }
      );
      expect(state.handoff).toMatchObject({ action: 'respond_to_user', responseIntent: 'reply' });
    } finally { read.mockRestore(); }
  });

  it('accepts a queued projection only after the same session completed its handoff', () => {
    const task = { status: 'completed' as const, chatSessionId: 'employee-chat' };
    const run = { sessionId: 'employee-chat' };
    const pending = { status: 'pending' as const, chatSessionId: 'employee-chat' };
    expect(isCompletedTaskRunOwnedBySession(task, run, pending, true)).toBe(true);
    expect(isCompletedTaskRunOwnedBySession(task, run, pending, false)).toBe(false);
    expect(
      isCompletedTaskRunOwnedBySession(task, run, { ...pending, chatSessionId: 'other-chat' }, true)
    ).toBe(false);
    expect(
      isCompletedTaskRunOwnedBySession(task, run, { ...pending, status: 'cancelled' }, true)
    ).toBe(false);
  });
  it('keeps a session-owned succeeded task run succeeded', () => {
    const sessionId = 'completed-owner-session';
    expect(
      isCompletedTaskRunOwnedBySession(
        { status: 'completed', chatSessionId: sessionId },
        { sessionId } as any,
        { status: 'succeeded', chatSessionId: sessionId } as any
      )
    ).toBe(true);
    expect(
      isCompletedTaskRunOwnedBySession(
        { status: 'active', chatSessionId: sessionId },
        { sessionId } as any,
        { status: 'succeeded', chatSessionId: sessionId } as any
      )
    ).toBe(false);
  });

  it.each([
    {
      responseIntent: 'reply',
      expectedDisposition: 'pending',
      expectedRun: 'running',
      expectedTask: 'active',
    },
    {
      responseIntent: undefined,
      expectedDisposition: 'completed',
      expectedRun: 'succeeded',
      expectedTask: 'completed',
    },
  ])(
    'records $responseIntent handoff without changing explicit completion',
    async ({ responseIntent, expectedDisposition, expectedRun, expectedTask }) => {
      const recordTaskRun = jest.fn().mockResolvedValue(undefined);
      const updateTask = jest.fn().mockResolvedValue(undefined);
      const setState = jest.fn().mockResolvedValue(true);
      const task = {
        id: 'task',
        name: 'Task',
        status: responseIntent === 'reply' ? 'paused' : 'active',
        nextRunAt: '2026-10-02T00:00:00.000Z',
        trigger: [],
      };
      const durableRun = { id: 'run', state: 'waiting', ownerId: null, sessionId: 'session' };
      const scheduler = {
        reconcileLateChatHandoff: (_run: unknown) => _run,
        readTaskRunTodosUnresolved: () => false,
        taskService: { recordTaskRun, updateTask },
        durableRuntime: {
          get: jest.fn().mockResolvedValue(durableRun),
          setState,
          appendEvent: jest.fn().mockResolvedValue({}),
        },
      };
      const disposition = await (
        TaskSchedulerService.prototype as any
      ).recordUserHandoffRunningTaskRun.call(
        scheduler,
        task,
        { id: 'run', status: 'running', startedAt: '2026-10-01T00:00:00.000Z' },
        { type: 'handoff', action: 'respond_to_user', responseIntent },
        new Date('2026-10-01T00:01:00.000Z')
      );
      expect(disposition).toBe(expectedDisposition);
      expect(recordTaskRun).toHaveBeenCalledWith(
        'task',
        expect.objectContaining({ status: expectedRun })
      );
      if (responseIntent === 'reply') {
        expect(setState).toHaveBeenCalledWith('run', 'paused');
        expect(updateTask).not.toHaveBeenCalled();
        expect(task.status).toBe('paused');
        expect(task.nextRunAt).toBe('2026-10-02T00:00:00.000Z');
      } else {
        expect(setState).not.toHaveBeenCalled();
        expect(updateTask).toHaveBeenCalledWith(
          'task',
          expect.objectContaining({ status: expectedTask })
        );
      }
    }
  );
});
