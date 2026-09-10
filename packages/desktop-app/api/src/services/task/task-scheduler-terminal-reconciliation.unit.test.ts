import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { isCompletedTaskRunOwnedBySession } =
  require('./task-scheduler-service') as typeof import('./task-scheduler-service');

describe('task scheduler terminal reconciliation', () => {
  it('accepts a queued projection only after the same session completed its handoff', () => {
    const task = { status: 'completed' as const, chatSessionId: 'employee-chat' };
    const run = { sessionId: 'employee-chat' };
    const pending = { status: 'pending' as const, chatSessionId: 'employee-chat' };
    expect(isCompletedTaskRunOwnedBySession(task, run, pending, true)).toBe(true);
    expect(isCompletedTaskRunOwnedBySession(task, run, pending, false)).toBe(false);
    expect(isCompletedTaskRunOwnedBySession(task, run, { ...pending, chatSessionId: 'other-chat' }, true)).toBe(false);
    expect(isCompletedTaskRunOwnedBySession(task, run, { ...pending, status: 'cancelled' }, true)).toBe(false);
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
});
