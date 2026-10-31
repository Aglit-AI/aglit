const parseActivityTime = (value: string | undefined): number => {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
};

export const shouldPreferTaskDefinition = (
  taskActivity: string | undefined,
  sessionActivity: string | undefined
): boolean => parseActivityTime(taskActivity) >= parseActivityTime(sessionActivity);

export const getLatestTaskActivity = (
  taskActivity: string | undefined,
  sessionActivity: string | undefined
): string | undefined =>
  shouldPreferTaskDefinition(taskActivity, sessionActivity)
    ? taskActivity || sessionActivity
    : sessionActivity || taskActivity;
