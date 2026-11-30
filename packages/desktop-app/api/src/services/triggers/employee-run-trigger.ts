import { setTimeout as delay } from 'node:timers/promises';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import type { Trigger, TriggerState } from './trigger';

const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];
const STABLE_CONNECTION_MS = 30_000;
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

async function* readStatuses(body: ReadableStream<Uint8Array>): AsyncGenerator<string | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      if (pending.length > 64 * 1024) throw new Error('Employee task-run stream record is too large');
      let end: number;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        if (!line.startsWith('data:')) continue;
        const event = JSON.parse(line.slice(5)) as { version?: unknown; status?: unknown } | null;
        if (event?.version !== 1 || (event.status !== null &&
            (typeof event.status !== 'string' || !event.status || event.status.length > 64))) {
          throw new Error('Invalid employee task-run status event');
        }
        yield event.status;
      }
    }
    if (pending) throw new Error('Incomplete employee task-run status event');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class EmployeeRunTrigger implements Trigger {
  private status = 'unknown';
  private failure?: Error;

  constructor(
    private readonly employeeId: string,
    private readonly taskId: string,
    private readonly runId: string,
    private readonly context: ToolExecutionContext
  ) {}

  async check(): Promise<TriggerState> {
    if (this.failure) throw this.failure;
    return { triggered: TERMINAL.has(this.status), status: this.status };
  }

  async subscribe(onChange: () => void): Promise<() => void> {
    const controller = new AbortController();
    const signal = this.context.abortSignal ? AbortSignal.any([this.context.abortSignal, controller.signal]) : controller.signal;
    void this.follow(signal, onChange).catch(error => {
      if (signal.aborted) return;
      this.failure = error instanceof Error ? error : new Error(String(error));
      onChange();
    });
    return () => controller.abort();
  }

  private async follow(signal: AbortSignal, onChange: () => void): Promise<void> {
    const { bindEmployeeTaskRunWatch } = await import('../devices/employee-task-dispatch');
    const { EmployeeTaskRunWatchRefused } = await import('../devices/private-employee-tools');
    let open: (() => Promise<Response>) | undefined;
    let failures = 0;
    while (!signal.aborted) {
      let snapshotAt: number | undefined;
      try {
        open ??= await bindEmployeeTaskRunWatch(this.employeeId, this.taskId, this.runId, this.context, signal);
        const response = await open();
        if (!response.body) throw new Error('Employee task-run stream has no body');
        for await (const status of readStatuses(response.body)) {
          if (signal.aborted) return;
          if (status === null) throw new EmployeeTaskRunWatchRefused('Employee task run is unavailable.');
          snapshotAt ??= Date.now();
          if (status !== this.status) {
            this.status = status;
            onChange();
          }
          if (TERMINAL.has(status)) return;
        }
        throw new Error('Employee task-run stream disconnected');
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof EmployeeTaskRunWatchRefused) throw error;
        if (snapshotAt !== undefined && Date.now() - snapshotAt >= STABLE_CONNECTION_MS) failures = 0;
        const retryMs = RETRY_DELAYS_MS[failures++];
        if (retryMs === undefined) throw new Error('Employee task-run change feed is unavailable.', { cause: error });
        await delay(retryMs, undefined, { signal, ref: false });
      }
    }
  }
}
