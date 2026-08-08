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
