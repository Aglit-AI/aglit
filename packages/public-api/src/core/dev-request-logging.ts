// Keep the first upstream failure visible; summarize identical local-dev repeats.
const failures = new Map<string, { lastLoggedAt: number; suppressed: number }>();

export function warnRepeatedUpstreamFailure(
  env: { ENVIRONMENT?: string; LOG_LEVEL?: string; DEBUG?: string },
  message: string,
  details: Record<string, unknown>
): void {
  const quietLocal = env.ENVIRONMENT === 'development' && env.LOG_LEVEL === 'warn' && !env.DEBUG;
  if (!quietLocal) {
    console.warn(message, details);
    return;
  }
  const key = JSON.stringify([message, details]);
  const previous = failures.get(key);
  const now = Date.now();
  if (previous && now - previous.lastLoggedAt < 30_000) {
    previous.suppressed += 1;
    return;
  }
  console.warn(message, {
    ...details,
    ...(previous?.suppressed ? { repeatedSinceLastLog: previous.suppressed } : {}),
  });
  failures.delete(key);
  failures.set(key, { lastLoggedAt: now, suppressed: 0 });
  if (failures.size > 128) failures.delete(failures.keys().next().value!);
}
