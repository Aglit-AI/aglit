import { randomUUID } from 'node:crypto';
import { inject, singleton } from 'tsyringe';
import {
  DurableTaskRuntimeStore,
  type DurableTaskPriority,
  type DurableTaskRun,
} from '../../runtime/desktop-task-runtime';

export type DurableTaskTriggerKind = 'manual' | 'time' | 'email' | 'webhook' | 'scenario';

export type DurableTaskEnqueueRequest = {
  taskId: string;
  trigger: {
    kind: DurableTaskTriggerKind;
    key: string;
    occurredAt?: number;
    payload?: Record<string, unknown>;
  };
  priority: DurableTaskPriority;
  runId?: string;
  sessionId?: string;
  availableAt?: number;
  resourceKey?: string;
};

export type DurableTaskEnqueueResult = {
  run: DurableTaskRun;
  deduplicated: boolean;
};

const MAX_TRIGGER_PAYLOAD_BYTES = 64 * 1024;

/**
 * The complete trigger boundary for the durable runtime.
 *
 * Callers validate their source-specific event, reduce it to this compact
 * envelope, and enqueue. This service intentionally has no provider,
 * completion, retry, notification, or deploy-recovery dependencies.
 */
@singleton()
export class TaskRunEnqueueService {
  constructor(@inject(DurableTaskRuntimeStore) private readonly runtime: DurableTaskRuntimeStore) {}

  async enqueue(request: DurableTaskEnqueueRequest): Promise<DurableTaskEnqueueResult> {
    const taskId = request.taskId.trim();
    const triggerKey = request.trigger.key.trim();
    if (!taskId) throw new Error('Durable task enqueue requires taskId');
    if (!triggerKey) throw new Error('Durable task enqueue requires a deterministic trigger key');

    const payload = request.trigger.payload;
    if (payload) {
      const payloadBytes = Buffer.byteLength(JSON.stringify(payload));
      if (payloadBytes > MAX_TRIGGER_PAYLOAD_BYTES) {
        throw new Error(
          `Durable task trigger payload exceeds ${MAX_TRIGGER_PAYLOAD_BYTES} bytes; persist the artifact and enqueue a reference`
        );
      }
    }

    const requestedRunId = request.runId ?? randomUUID();
    const run = await this.runtime.enqueue({
      taskId,
      runId: requestedRunId,
      sessionId: request.sessionId,
      triggerKind: request.trigger.kind,
      triggerKey: `${taskId}:${triggerKey}`,
      priority: request.priority,
      availableAt: request.availableAt ?? request.trigger.occurredAt,
      payload,
      resourceKey: request.resourceKey,
    });
    return { run, deduplicated: run.id !== requestedRunId };
  }
}
