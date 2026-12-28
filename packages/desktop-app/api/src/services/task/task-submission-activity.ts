// API and Electron may load separate copies of this module in one desktop.
const activityKey = Symbol.for('aglit.task-submission-activity.v1');
const host = process as typeof process & {
  [activityKey]?: { active: number; changedAt: number };
};
const activity = host[activityKey] ??= { active: 0, changedAt: -Infinity };

export async function withTaskSubmission<T>(submit: () => Promise<T>): Promise<T> {
  activity.active++;
  try {
    return await submit();
  } finally {
    activity.active--;
    activity.changedAt = performance.now();
  }
}

// Cover gaps between submissions and give the response time to reach its sender.
// Listing tasks, polling and long-running providers never refresh this window.
export function taskSubmissionBusy(): boolean {
  return activity.active > 0 || performance.now() - activity.changedAt < 30_000;
}
