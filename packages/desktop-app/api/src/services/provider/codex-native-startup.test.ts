/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CodexNativeConversation, spawnCodexNativeInvocation } from './codex-native-invocation';

it('allows initial database migration to finish after the ordinary RPC deadline', async () => {
  jest.useFakeTimers();
  const requests: any[] = [];
  const events: any[] = [];
  const conversation = new CodexNativeConversation({
    sessionId: 'startup',
    input: { prompt: 'Continue' },
    mailbox: { peekNativeUserEntries: () => [], acknowledgeNativeUserEntry: () => {} },
    write: request => requests.push(request),
    emit: event => events.push(event),
    finish: () => {},
  });
  try {
    const started = conversation.start();
    await jest.advanceTimersByTimeAsync(31_000);
    expect(events).toEqual([]);
    conversation.receive({ id: requests[0].id, result: {} });
    await jest.advanceTimersByTimeAsync(0);
    const thread = requests.find(request => request.method === 'thread/start');
    conversation.receive({ id: thread.id, result: { thread: { id: 'existing', turns: [] } } });
    await jest.advanceTimersByTimeAsync(0);
    const turn = requests.find(request => request.method === 'turn/start');
    conversation.receive({ id: turn.id, result: { turn: { id: 'turn' } } });
    await started;
    expect(events.some(event => event.type === 'turn.failed')).toBe(false);
  } finally {
    conversation.stop();
    jest.useRealTimers();
  }
});

it('bounds initialization when the provider never acknowledges startup', async () => {
  jest.useFakeTimers();
  const events: any[] = [];
  const conversation = new CodexNativeConversation({
    sessionId: 'startup',
    input: { prompt: 'Continue' },
    mailbox: { peekNativeUserEntries: () => [], acknowledgeNativeUserEntry: () => {} },
    write: () => {},
    emit: event => events.push(event),
    finish: () => {},
  });
  try {
    const started = conversation.start();
    await jest.advanceTimersByTimeAsync(120_000);
    await started;
    expect(events).toContainEqual({
      type: 'turn.failed',
      error: { message: 'Codex native request timed out: initialize' },
    });
  } finally {
    conversation.stop();
    jest.useRealTimers();
  }
});

it('keeps the 30-second deadline for RPCs after initialization', async () => {
  jest.useFakeTimers();
  const events: any[] = [];
  let conversation: CodexNativeConversation;
  conversation = new CodexNativeConversation({
    sessionId: 'startup',
    input: { prompt: 'Continue' },
    mailbox: { peekNativeUserEntries: () => [], acknowledgeNativeUserEntry: () => {} },
    write: request => {
      if (request.method === 'initialize')
        queueMicrotask(() => conversation.receive({ id: request.id, result: {} }));
    },
    emit: event => events.push(event),
    finish: () => {},
  });
  try {
    const started = conversation.start();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(30_000);
    await started;
    expect(events).toContainEqual({
      type: 'turn.failed',
      error: { message: 'Codex native request timed out: thread/start' },
    });
  } finally {
    conversation.stop();
    jest.useRealTimers();
  }
});

it('retains a bounded tail of startup stderr until the router subscribes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-startup-'));
  const marker = path.join(dir, 'ready');
  const diagnostic = 'state db backfill is running; waiting before startup initialization';
  const handle = spawnCodexNativeInvocation({
    command: process.execPath,
    args: [
      '-e',
      `process.stderr.write('x'.repeat(20000) + ${JSON.stringify(diagnostic)}, () => require('fs').writeFileSync(${JSON.stringify(marker)}, 'ready')); process.stdin.resume();`,
    ],
    env: process.env,
    cwd: dir,
    sessionId: 'startup',
    input: { prompt: 'Continue' },
    guard: { manifestPath: path.join(dir, 'hooks.json'), command: 'unused', matcher: '^Bash$' },
    mailbox: { peekNativeUserEntries: () => [], acknowledgeNativeUserEntry: () => {} },
    displayCommand: 'startup fixture',
    cleanupFn: async () => {},
    terminateFn: async () => {},
  });
  try {
    const deadline = Date.now() + 2000;
    while (!fs.existsSync(marker) && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 10));
    expect(fs.existsSync(marker)).toBe(true);
    // The child's write completed before the router attaches its listener.
    await new Promise(resolve => setImmediate(resolve));
    const stderr = await new Promise<string>(resolve =>
      handle.stderr.once('data', data => resolve(String(data)))
    );
    expect(stderr.endsWith(diagnostic)).toBe(true);
    expect(stderr.length).toBeLessThanOrEqual(16 * 1024);
  } finally {
    const exit = new Promise(resolve => handle.onExit(resolve));
    await handle.kill();
    await exit;
    await handle.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
