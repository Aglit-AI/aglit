import { createSessionEventsSseLifecycle } from './session-events-sse-lifecycle';

describe('createSessionEventsSseLifecycle', () => {
  it('never writes queued events after disconnect and cleans up once', () => {
    const writeEvent = jest.fn(() => true);
    const cleanup = jest.fn();
    const closeResponse = jest.fn();
    const lifecycle = createSessionEventsSseLifecycle({
      isConnectionClosed: () => false,
      writeEvent,
      writeComment: () => true,
      cleanup,
      closeResponse,
      onWriteFailure: jest.fn(),
      onFailureLimit: jest.fn(),
    });

    lifecycle.disconnect();
    lifecycle.disconnect(true);
    expect(lifecycle.writeEvent({ type: 'queued-after-close' })).toBe(false);

    expect(writeEvent).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(closeResponse).not.toHaveBeenCalled();
  });

  it('closes the unusable response after the bounded write-failure limit', () => {
    const writeEvent = jest.fn(() => false);
    const cleanup = jest.fn();
    const closeResponse = jest.fn();
    const onWriteFailure = jest.fn();
    const onFailureLimit = jest.fn();
    const lifecycle = createSessionEventsSseLifecycle({
      isConnectionClosed: () => false,
      writeEvent,
      writeComment: () => true,
      cleanup,
      closeResponse,
      onWriteFailure,
      onFailureLimit,
      maxConsecutiveFailures: 3,
    });

    lifecycle.writeEvent({ sequence: 1 });
    lifecycle.writeEvent({ sequence: 2 });
    lifecycle.writeEvent({ sequence: 3 });
    lifecycle.writeEvent({ sequence: 4 });

    expect(writeEvent).toHaveBeenCalledTimes(3);
    expect(onWriteFailure).toHaveBeenCalledTimes(3);
    expect(onFailureLimit).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(closeResponse).toHaveBeenCalledTimes(1);
    expect(lifecycle.isDisconnected()).toBe(true);
  });

  it('disconnects silently when the socket is already closed', () => {
    const writeEvent = jest.fn();
    const cleanup = jest.fn();
    const onWriteFailure = jest.fn();
    const lifecycle = createSessionEventsSseLifecycle({
      isConnectionClosed: () => true,
      writeEvent,
      writeComment: () => true,
      cleanup,
      closeResponse: jest.fn(),
      onWriteFailure,
      onFailureLimit: jest.fn(),
    });

    expect(lifecycle.writeEvent({ type: 'late' })).toBe(false);
    expect(writeEvent).not.toHaveBeenCalled();
    expect(onWriteFailure).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
