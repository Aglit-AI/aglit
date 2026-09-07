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
  if (!run.proof && !run.proofFramePath && !run.proofThumbnailPath) return summary as Task;
  // Completion proof belongs in the list response; workflow snapshots and logs do not.
  return {
    ...summary,
    latestRun: {
      id: run.id,
      taskId: run.taskId,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      proof: run.proof,
      proofFramePath: run.proofFramePath,
      proofThumbnailPath: run.proofThumbnailPath,
    },
  } as Task;
};

export const compactTasksForList = (tasks: Task[]): Task[] => tasks.map(compactTaskForList);
