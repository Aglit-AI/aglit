import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import { streamPublisherPresence } from './publisher-presence-stream';
import {
  rememberPublisherPresence,
  resetPublisherPresenceForTests,
} from './publisher-presence-store';

it('streams readiness changes only for the selected host and cleans up on disconnect', () => {
  jest.useFakeTimers();
  resetPublisherPresenceForTests();
  const response = Object.assign(new EventEmitter(), {
    setHeader: jest.fn(),
    flushHeaders: jest.fn(),
    write: jest.fn(() => true),
    end: jest.fn(),
  });
  try {
    streamPublisherPresence(response as unknown as Response, 'display-1', 'agle');
    expect(response.write).toHaveBeenLastCalledWith('event: snapshot\ndata: {"publishers":[]}\n\n');
    const lease = {
      deviceId: 'other',
      streamId: 'display-1',
      realtimeSessionId: 'publisher',
      videoTrackName: 'video',
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    rememberPublisherPresence(lease);
    expect(response.write).toHaveBeenLastCalledWith('event: snapshot\ndata: {"publishers":[]}\n\n');
    rememberPublisherPresence({ ...lease, deviceId: 'agle' });
    expect(response.write.mock.calls.at(-1)?.[0]).toContain('"deviceId":"agle"');
    response.emit('close');
    const writes = response.write.mock.calls.length;
    rememberPublisherPresence({ ...lease, deviceId: 'agle' });
    expect(response.write).toHaveBeenCalledTimes(writes);
    expect(response.end).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    resetPublisherPresenceForTests();
    jest.useRealTimers();
  }
});

it('bounds idle subscriptions and releases listeners on expiry', () => {
  jest.useFakeTimers();
  resetPublisherPresenceForTests();
  const response = Object.assign(new EventEmitter(), {
    setHeader: jest.fn(),
    flushHeaders: jest.fn(),
    write: jest.fn(() => true),
    end: jest.fn(),
  });
  try {
    streamPublisherPresence(response as unknown as Response, 'display-1', 'agle');
    jest.advanceTimersByTime(30_000);
    expect(response.end).toHaveBeenCalledTimes(1);
    expect(response.listenerCount('close')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    resetPublisherPresenceForTests();
    jest.useRealTimers();
  }
});
