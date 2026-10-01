/** Shared presentation rule for canonical persisted task trigger state. */
export function getActiveTaskTriggers<T extends { type: string }>(
  triggers: readonly T[],
  status: string,
  nextRunAt: string | null | undefined
): T[] {
  if (status !== 'active') return [];
  const hasScheduledRun =
    typeof nextRunAt === 'string' &&
    nextRunAt.trim().length > 0 &&
    Number.isFinite(Date.parse(nextRunAt));
  return triggers.filter(trigger =>
    trigger.type === 'time'
      ? hasScheduledRun
      : trigger.type === 'email' || trigger.type === 'webhook'
  );
}
