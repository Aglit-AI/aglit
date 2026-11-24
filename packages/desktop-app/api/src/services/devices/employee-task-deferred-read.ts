import { isPendingNativeApprovalRecord } from '../tool/deferred-tool-result-contract';
export async function performDeferredEmployeeRunRead<Result extends {
  _meta?: Record<string, unknown>;
}>(options: {
  existing: boolean;
  deadlineAt: number;
  executionId: string;
  invoke: (timeoutMs: number) => Promise<Result | null>;
  readExact: (timeoutMs: number) => Promise<Result | null>;
  throwIfAborted: () => void;
  now?: () => number;
}): Promise<Result | null> {
  const now = options.now ?? Date.now;
  const remaining = () => Math.min(30000, Math.max(0, options.deadlineAt - now()));
  const read = () => {
    options.throwIfAborted();
    const timeoutMs = remaining();
    return timeoutMs > 0 ? options.readExact(timeoutMs) : Promise.resolve(null);
  };
  if (options.existing) return read();
  options.throwIfAborted();
  const timeoutMs = remaining();
  if (timeoutMs <= 0) return null;
  let result: Result | null;
  try {
    result = await options.invoke(timeoutMs);
  } catch (error) {
    options.throwIfAborted();
    try {
      return await read();
    } catch (recoveryError) {
      throw new Error(
        `Employee get_run response unavailable; original execution ${options.executionId} retained. ` +
        `Operation: ${error instanceof Error ? error.message : String(error)}. ` +
        `Exact read: ${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`
      );
    }
  }
  if (!result) return read();
  const meta = result._meta;
  const outcome = meta?.result as { status?: unknown; run?: unknown; isExecuting?: unknown } | undefined;
  const pending = meta?.isExecuting === true || meta?.status === 'pending' ||
    outcome?.isExecuting === true || (outcome?.status === 'pending' && !outcome.run) ||
    isPendingNativeApprovalRecord({ metadata: meta, response: result });
  return pending ? read() : result;
}