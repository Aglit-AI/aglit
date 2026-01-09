import { AsyncLocalStorage } from 'async_hooks';

interface LoggingContext {
  sessionId?: string;
}

const loggingContext = new AsyncLocalStorage<LoggingContext>();

export function runWithSessionId<T>(sessionId: string, fn: () => T): T {
  return loggingContext.run({ sessionId }, fn);
}

export function getSessionIdFromContext(): string | undefined {
  const store = loggingContext.getStore();
  return store?.sessionId;
}
