import { createHash } from 'node:crypto';
import type { PipelineStepCompletion } from '@aglit-ai/pipeline-app/device-service';
import type { TaskService } from '../task/task-service';

type RepairStore = Pick<TaskService, 'listTasks' | 'getTaskForExecution'>;
type Failure = Pick<PipelineStepCompletion, 'pipelineId' | 'nodeKey' | 'attemptId' | 'completedAt' | 'runId'>;
type Owner = { deviceId: string; employeeId: string };

// Overlapping controller callbacks must finish admission before another can
// check the same step. The task itself survives controller restarts.
const admissions = new Map<string, Promise<void>>();
export async function withPipelineRepair<T>(owner: Owner, step: Failure, admit: () => Promise<T>) {
  const key = JSON.stringify([owner.deviceId, owner.employeeId, step.pipelineId, step.nodeKey]);
  const previous = admissions.get(key) ?? Promise.resolve();
  const result = previous.then(admit);
  const settled = result.then(() => {}, () => {});
  admissions.set(key, settled);
  try { return await result; }
  finally { if (admissions.get(key) === settled) admissions.delete(key); }
}

export async function selectPipelineRepair(tasks: RepairStore, owner: Owner, step: Failure) {
  const prefix = ['pipeline-unblock', owner.deviceId, owner.employeeId, step.pipelineId, step.nodeKey];
  const original = `Pipeline ${step.pipelineId}, run ${step.runId}, attempt ${step.attemptId},`;
  const resolved = (status: string) => status === 'completed' || status === 'cancelled';
  let previous: string | null = null;
  for (;;) {
    const hash: string = createHash('sha256').update(JSON.stringify([...prefix, previous])).digest('hex');
    const taskId: string = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    const existing = await tasks.getTaskForExecution(taskId);
    if (existing) {
      if (!resolved(existing.status) || Date.parse(step.completedAt) <= Date.parse(existing.updatedAt)) {
        // A failed first push can retry for its original attempt only.
        const retry = !resolved(existing.status) && existing.description?.split('\n')[1]?.startsWith(original);
        return { taskId, create: false, suppress: !retry };
      }
      previous = taskId;
      continue;
    }
    // Older controllers used run- or cause-specific IDs. Match the original
    // generated instruction, never the editable chat title or a step label.
    if (!previous) {
      const catalogue = await tasks.listTasks({ includeSessionMetadata: false, includeLatestRuns: false });
      for (const task of catalogue) {
        if (!task.categories?.includes('pipeline-incident')) continue;
        const config = task.sequence?.tool?.config;
        if (config?.toolId !== 'p1_chat' || config.employeeId !== owner.employeeId) continue;
        const message = (config.arguments as { message?: unknown } | undefined)?.message;
        if (typeof message !== 'string') continue;
        const [heading, reference] = message.split('\n', 2);
        if (!heading.endsWith(`(${step.nodeKey}). You are the Pipeline controller employee: unblock it.`) ||
            !reference?.startsWith(`Pipeline ${step.pipelineId}, run `)) continue;
        const current = await tasks.getTaskForExecution(task.id);
        if (current && (!resolved(current.status) || Date.parse(step.completedAt) <= Date.parse(current.updatedAt))) {
          return { taskId: current.id, create: false, suppress: resolved(current.status) || !reference.startsWith(original) };
        }
      }
    }
    return { taskId, create: true, suppress: false };
  }
}
