// Only transport failures suppress background reads. Auth failures must reach
// their existing invalidation handlers; writes and event streams never use this.
const failures = new Map<string, { until: number; status: number }>();
const unavailable = new Set([408, 502, 503, 504, 524, 530]);

export async function withRemoteReadBackoff<T>(
  scope: string,
  operation: () => Promise<T>
): Promise<T> {
  const failure = failures.get(scope);
  if (failure && failure.until > Date.now()) {
    throw Object.assign(new Error('This employee is temporarily unreachable. Retry shortly.'), {
      status: failure.status,
      retryAfterMs: failure.until - Date.now(),
    });
  }
  try {
    const result = await operation();
    if (result instanceof Response && unavailable.has(result.status)) {
      failures.set(scope, { until: Date.now() + 5_000, status: result.status });
    } else if (failures.get(scope) === failure) {
      failures.delete(scope);
    }
    return result;
  } catch (error) {
    const status = (error as { status?: number })?.status ??
      ((error as { name?: string })?.name === 'TimeoutError' ? 504 : undefined);
    if (status && unavailable.has(status)) {
      failures.set(scope, { until: Date.now() + 5_000, status });
      // Bound memory without evicting a healthy connection or caching any data.
      if (failures.size > 128) failures.delete(failures.keys().next().value!);
    }
    throw error;
  }
}
