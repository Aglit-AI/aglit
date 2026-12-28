import type { Task } from '@aglit-ai/types';

/**
 * Task lists are navigation summaries, not task-run detail responses. Persisted tasks may retain
 * a complete latest run (workflow snapshots, node results, and logs), which can be many kilobytes
 * per row even when listTasks deliberately skips run hydration. Keep the scalar latest-run fields
 * used by task cards and require p1_task get/get_run for the full run payload.
 */
export const compactTaskForList = (task: Task): Task => {
  if (!task.latestRun) return task;
  const { latestRun, ...summary } = task;
  const run = latestRun as Record<string, unknown>;
  return {
    ...summary,
    latestRun: {
      id: run.id,
      taskId: run.taskId,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      ...(run.proof ? { proof: run.proof } : {}),
      ...(run.proofFramePath ? { proofFramePath: run.proofFramePath } : {}),
      ...(run.proofThumbnailPath ? { proofThumbnailPath: run.proofThumbnailPath } : {}),
    },
  } as Task;
};

export const compactTasksForList = (tasks: Task[]): Task[] => tasks.map(compactTaskForList);


/** Agent navigation only. Exact get/get_run remains authoritative before mutations. */
export function summarizeTaskForNavigation(task: Task): Record<string, unknown> {
  const summary: Record<string, unknown> = {};
  for (const key of ['id', 'ticketId', 'name', 'kind', 'status', 'teamConcurrencyId', 'employeeConcurrencyId',
    'requestedByEmail', 'participantEmails', 'parentTaskId', 'priority', 'resolution', 'attentionReason', 'chatSessionId',
    'latestRunId', 'latestRunExecution', 'latestRunChatSessionId', 'latestRunStatus', 'latestRunStartedAt',
    'latestRunFinishedAt', 'createdAt', 'updatedAt', 'nextRunAt',
    'parentTaskReference', 'chatTarget', 'percentageComplete', 'progress']) {
    const value = (task as unknown as Record<string, unknown>)[key];
    if (value !== undefined && (value !== null || key === 'attentionReason' || key === 'nextRunAt' || key === 'percentageComplete')) summary[key] = value;
  }
  if (task.description) {
    summary.description = task.description.slice(0, 1200);
    if (task.description.length > 1200) summary.descriptionTruncated = true;
  }
  if (typeof task.latestRunSummary === 'string') {
    summary.latestRunSummary = task.latestRunSummary.slice(0, 600);
  }
  return summary;
}
