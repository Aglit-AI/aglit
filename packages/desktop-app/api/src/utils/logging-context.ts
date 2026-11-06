import { AsyncLocalStorage } from 'async_hooks';

export interface LoggingContext {
  sessionId?: string;
  taskId?: string;
  employeeId?: string;
  userId?: string;
}

const loggingContext = new AsyncLocalStorage<LoggingContext>();

export function runWithSessionId<T>(sessionId: string, fn: () => T): T {
  return runWithLoggingContext({ sessionId }, fn);
}

/** Diagnostic metadata only; never use these IDs to authorize a request. */
export function runWithLoggingContext<T>(context: LoggingContext, fn: () => T): T {
  const merged = { ...loggingContext.getStore() };
  for (const key of ['sessionId', 'taskId', 'employeeId', 'userId'] as const) {
    const value = context[key];
    if (value !== undefined) {
      // Bound and reject controls to prevent IDs from injecting log lines.
      if (value && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value)) merged[key] = value;
      else delete merged[key];
    }
  }
  return loggingContext.run(Object.freeze(merged), fn);
}

export function getLoggingContext(): Readonly<LoggingContext> {
  return loggingContext.getStore() ?? {};
}

export function formatLoggingArgs(args: unknown[]): unknown[] {
  const context = getLoggingContext();
  if (Object.keys(context).length === 0) return args;
  const prefix = `[Context: ${JSON.stringify(context)}]`;
  if (typeof args[0] === 'string' && (args[0] === prefix || args[0].startsWith(`${prefix} `))) {
    return args;
  }
  return typeof args[0] === 'string'
    ? [`${prefix} ${args[0]}`, ...args.slice(1)]
    : [prefix, ...args];
}

export function getSessionIdFromContext(): string | undefined {
  const store = loggingContext.getStore();
  return store?.sessionId;
}
