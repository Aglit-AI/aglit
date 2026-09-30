/// <reference types="jest" />
import { EventEmitter } from 'events';
import { request } from 'http';
import type { Request, Response } from 'express';
import type { FileStorageManager } from '../file-storage-manager';
import { forwardTerminalRequestToOwner } from './terminal-owner-routing';

jest.mock('http', () => ({ request: jest.fn() }));

describe('terminal owner approval lifetime', () => {
  let upstream: EventEmitter & { end: jest.Mock; destroy: jest.Mock };
  let finishResponse: (response: unknown) => void;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(process, 'kill').mockImplementation(() => true);
    upstream = Object.assign(new EventEmitter(), { end: jest.fn(), destroy: jest.fn() });
    jest.mocked(request).mockImplementation(((
      _options: unknown,
      callback: typeof finishResponse
    ) => {
      finishResponse = callback;
      return upstream;
    }) as unknown as typeof request);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  async function start() {
    const req = {
      body: { method: 'tools/call' },
      headers: {},
      socket: { localPort: 41000 },
      originalUrl: '/agents/agent/tools/execute',
    } as unknown as Request;
    const res = Object.assign(new EventEmitter(), {
      headersSent: false,
      destroyed: false,
      writableEnded: false,
      setHeader: jest.fn(),
      destroy: jest.fn(),
    });
    const storage = {
      get: jest
        .fn()
        .mockResolvedValueOnce({
          agentId: 'agent',
          sessionId: 'session',
          isActive: true,
          ownerProcessPid: process.pid + 1,
        })
        .mockResolvedValueOnce({
          generations: {
            owner: { pid: process.pid + 1, status: 'ready', mainPort: 41001, remotePort: 41002 },
          },
        }),
    };
    const completion = forwardTerminalRequestToOwner(
      req,
      res as unknown as Response,
      storage as unknown as FileStorageManager,
      {
        agentId: 'agent',
        sessionId: 'session',
        toolId: 'p1_terminal',
        args: { action: 'view', windowId: 'terminal' },
      }
    );
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
    return { completion, res };
  }

  function respond() {
    const response = Object.assign(new EventEmitter(), {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      pipe: jest.fn(),
    });
    response.pipe.mockImplementation(() => response.emit('end'));
    finishResponse(response);
  }

  it('keeps an acknowledged owner request alive while approval exceeds 30 seconds', async () => {
    const { completion, res } = await start();
    upstream.emit('information', { statusCode: 100 });
    jest.advanceTimersByTime(60_000);
    expect(upstream.destroy).not.toHaveBeenCalled();
    respond();
    await expect(completion).resolves.toBe(true);
    expect(res.setHeader).toHaveBeenCalledWith('content-type', 'application/json');
  });

  it('still bounds an owner that never acknowledges startup', async () => {
    const { completion } = await start();
    jest.advanceTimersByTime(30_000);
    expect(upstream.destroy).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Terminal owner did not return response headers within 30 seconds',
      })
    );
    upstream.emit('error', new Error('startup timed out'));
    await expect(completion).rejects.toThrow('outcome is unverified');
  });

  it('releases an acknowledged request when its caller disconnects', async () => {
    const { completion, res } = await start();
    upstream.emit('information', { statusCode: 100 });
    res.emit('close');
    expect(upstream.destroy).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Terminal owner client disconnected',
      })
    );
    upstream.emit('error', new Error('client disconnected'));
    await expect(completion).rejects.toThrow('client disconnected');
  });
});
