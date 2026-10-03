/** Keep the original hourly policy compatible with the requested half-hour cadence. */
export function isSupportedPersistentReportTrigger(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const trigger = value as Record<string, unknown>;
  if (trigger.type !== 'time') return false;
  return (
    trigger.frequency === 'hourly' ||
    (trigger.frequency === 'custom' && trigger.cronExpression === '*/30 * * * *')
  );
}
