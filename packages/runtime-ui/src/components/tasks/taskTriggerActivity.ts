export const hasFutureTaskRun = (nextRunAt: string | null | undefined, now = Date.now()): boolean =>
  typeof nextRunAt === 'string' && Date.parse(nextRunAt) > now;

/** Shared presentation rule for canonical persisted task trigger state. */
export function getActiveTaskTriggers<T extends { type: string; frequency?: string }>(
  triggers: readonly T[],
  status: string,
  nextRunAt: string | null | undefined,
  now = Date.now()
): T[] {
  if (status !== 'active') return [];
  const hasScheduledRun = hasFutureTaskRun(nextRunAt, now);
  return triggers.filter(trigger =>
    trigger.type === 'time'
      ? hasScheduledRun || Boolean(trigger.frequency && trigger.frequency !== 'once')
      : trigger.type === 'email' || trigger.type === 'webhook'
  );
}
