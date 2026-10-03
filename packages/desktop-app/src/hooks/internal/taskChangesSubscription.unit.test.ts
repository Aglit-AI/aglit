import { ReadableStream } from 'node:stream/web';
import { createTaskChangesSubscriptions } from './taskChangesSubscription';

jest.mock('../../api/runtime-api', () => ({ runtimeAPI: {} }));
const tick = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};
const encoder = new TextEncoder();
const response = (body: InstanceType<typeof ReadableStream>, status = 200) =>
  ({
    ok: status === 200,
    status,
    body,
    headers: new Map(),
  }) as unknown as Response;
const textResponse = (text: string, status = 200) =>
  response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(text));
        controller.close();
      },
    }),
    status
  );

describe('task change subscriptions', () => {
  afterEach(() => jest.useRealTimers());
  it('shares task/project streams, parses split frames and aborts after the last reader', async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const open = jest.fn(async (_scope, signal: AbortSignal) => {
      signal.addEventListener('abort', () => stream.close());
      return response(
        new ReadableStream({
          start(controller) {
            stream = controller as any;
          },
        })
      );
    });
    const subscribe = createTaskChangesSubscriptions({ open, decode: async event => event });
    const tasks = jest.fn();
    const projects = jest.fn();
    const scope = { deviceId: 'a', workspaceId: 'w' };
    const releaseTask = subscribe('account-a', scope, tasks);
    const releaseProject = subscribe('account-a', scope, projects);
    await tick();
    expect(open).toHaveBeenCalledTimes(1);
    stream.enqueue(encoder.encode('data: {"type":"tasks_'));
    stream.enqueue(encoder.encode('changed"}\r\n\r\n'));
    await tick();
    expect(tasks).toHaveBeenCalledTimes(1);
    expect(projects).toHaveBeenCalledTimes(1);
    releaseTask();
    expect(open.mock.calls[0][1].aborted).toBe(false);
    releaseProject();
    await tick();
    expect(open.mock.calls[0][1].aborted).toBe(true);
  });
  it('reconnects after EOF, reconciles from the initial event and stops on access denial', async () => {
    jest.useFakeTimers();
    const open = jest
      .fn()
      .mockResolvedValueOnce(textResponse('data: {"type":"tasks_changed"}\n\n'))
      .mockResolvedValueOnce(textResponse('', 403));
    const subscribe = createTaskChangesSubscriptions({ open, decode: async event => event });
    const changed = jest.fn();
    const release = subscribe('a', { deviceId: 'd', workspaceId: 'w' }, changed);
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1000);
    await tick();
    expect(open).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(120000);
    await tick();
    expect(open).toHaveBeenCalledTimes(2);
    release();
    expect(jest.getTimerCount()).toBe(0);
  });
  it('keeps older generations fresh until they upgrade to task invalidations', async () => {
    jest.useFakeTimers();
    const open = jest
      .fn()
      .mockResolvedValueOnce(textResponse('data: {"type":"sessions","sessions":[]}\n\n'))
      .mockResolvedValueOnce(textResponse('data: {"type":"tasks_changed"}\n\n'))
      .mockResolvedValueOnce(textResponse('', 403));
    const subscribe = createTaskChangesSubscriptions({ open, decode: async event => event });
    const changed = jest.fn();
    const release = subscribe('a', { deviceId: 'd', workspaceId: 'w' }, changed);
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(29000);
    await tick();
    expect(open).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1000);
    await tick();
    expect(changed).toHaveBeenCalledTimes(2);
    release();
    expect(jest.getTimerCount()).toBe(0);
  });
  it('isolates identities and target devices', async () => {
    const open = jest.fn(
      (_scope, signal: AbortSignal) =>
        new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    const subscribe = createTaskChangesSubscriptions({ open, decode: async event => event });
    const releases = [
      subscribe('a', { deviceId: 'd1', workspaceId: 'w' }, jest.fn()),
      subscribe('a', { deviceId: 'd2', workspaceId: 'w' }, jest.fn()),
      subscribe('b', { deviceId: 'd1', workspaceId: 'w' }, jest.fn()),
    ];
    expect(open).toHaveBeenCalledTimes(3);
    releases.forEach(release => release());
    await tick();
  });
});
