import { EventEmitter } from 'node:events';
import { streamTaskChanges } from './task-changes-stream';
import { writeRemoteSseData } from './remote-access-sse';
jest.mock('./remote-access-sse', () => ({
  writeRemoteSseData: jest.fn(() => true),
  writeRemoteSseComment: jest.fn(() => true),
}));
describe('task invalidation stream', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });
  afterEach(() => jest.useRealTimers());
  it('subscribes before the initial snapshot and coalesces bursts without leaking data', async () => {
    const req = new EventEmitter();
    const res = Object.assign(new EventEmitter(), { end: jest.fn() });
    const release = jest.fn();
    const callbacks: Array<() => void> = [];
    const storage = {
      subscribeNamespace: jest.fn(async (_namespace, callback) => {
        callbacks.push(callback);
        return release;
      }),
    };
    await streamTaskChanges(req as any, res as any, storage as any);
    expect(storage.subscribeNamespace).toHaveBeenCalledTimes(2);
    expect(writeRemoteSseData).toHaveBeenCalledWith(req, res, { type: 'tasks_changed' });
    callbacks.forEach(callback => {
      callback();
      callback();
    });
    jest.advanceTimersByTime(100);
    expect(writeRemoteSseData).toHaveBeenCalledTimes(2);
    res.emit('close');
    expect(release).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
    callbacks.forEach(callback => callback());
    jest.advanceTimersByTime(30000);
    expect(writeRemoteSseData).toHaveBeenCalledTimes(2);
  });
  it('releases an asynchronously opened subscription if the client disconnected', async () => {
    const req = new EventEmitter();
    const res = Object.assign(new EventEmitter(), { end: jest.fn() });
    const release = jest.fn();
    let resolve!: (value: () => void) => void;
    const storage = {
      subscribeNamespace: jest.fn(
        () =>
          new Promise<() => void>(r => {
            resolve = r;
          })
      ),
    };
    const pending = streamTaskChanges(req as any, res as any, storage as any);
    res.emit('close');
    resolve(release);
    await pending;
    expect(release).toHaveBeenCalledTimes(1);
    expect(writeRemoteSseData).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });
});
