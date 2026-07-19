import type { Task } from '@aglit-ai/types';

/**
 * Task lists are navigation summaries, not task-run detail responses. Persisted tasks may retain
 * a complete latest run (workflow snapshots, node results, and logs), which can be many kilobytes
 * per row even when listTasks deliberately skips run hydration. Keep the scalar latest-run fields
 * used by task cards and require p1_task get/get_run for the full run payload.
 */
export const compactTaskForList = (task: Task): Task => {
  if (!task.latestRun) return task;
  const { latestRun: _latestRun, ...summary } = task;
  return summary as Task;
};

export const compactTasksForList = (tasks: Task[]): Task[] => tasks.map(compactTaskForList);
