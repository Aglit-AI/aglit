export interface SessionEventsSseLifecycleOptions<TEvent> {
  isConnectionClosed: () => boolean;
  writeEvent: (event: TEvent) => boolean;
  writeComment: () => boolean;
  cleanup: () => void;
  closeResponse: () => void;
  onWriteFailure: (error: unknown, consecutiveFailures: number, maxFailures: number) => void;
  onFailureLimit: () => void;
  maxConsecutiveFailures?: number;
}

export interface SessionEventsSseLifecycle<TEvent> {
  disconnect: (closeResponse?: boolean) => void;
  isDisconnected: () => boolean;
  writeEvent: (event: TEvent) => boolean;
  writeKeepAlive: () => boolean;
}

/** Owns writes and idempotent cleanup for one session-events SSE response. */
export function createSessionEventsSseLifecycle<TEvent>(
  options: SessionEventsSseLifecycleOptions<TEvent>
): SessionEventsSseLifecycle<TEvent> {
  const maxFailures = options.maxConsecutiveFailures ?? 3;
  let disconnected = false;
  let consecutiveFailures = 0;

  const disconnect = (closeResponse = false) => {
    if (disconnected) return;
    disconnected = true;
    options.cleanup();
    if (closeResponse) options.closeResponse();
  };

  const writeEvent = (event: TEvent): boolean => {
    // Subscriber removal cannot cancel callbacks that were already queued.
    if (disconnected) return false;
    if (options.isConnectionClosed()) {
      disconnect();
      return false;
    }
    try {
      if (!options.writeEvent(event)) {
        if (options.isConnectionClosed()) {
          disconnect();
          return false;
        }
        throw new Error('Failed to write SSE payload');
      }
      consecutiveFailures = 0;
      return true;
    } catch (error) {
      consecutiveFailures += 1;
      options.onWriteFailure(error, consecutiveFailures, maxFailures);
      if (consecutiveFailures >= maxFailures) {
        options.onFailureLimit();
        disconnect(true);
      }
      return false;
    }
  };

  const writeKeepAlive = (): boolean => {
    if (disconnected) return false;
    if (options.isConnectionClosed()) {
      disconnect();
      return false;
    }
    if (!options.writeComment()) {
      disconnect(true);
      return false;
    }
    return true;
  };

  return {
    disconnect,
    isDisconnected: () => disconnected,
    writeEvent,
    writeKeepAlive,
  };
}
