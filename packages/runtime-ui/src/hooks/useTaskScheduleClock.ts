import { useEffect, useReducer } from 'react';

/** Refresh schedule presentation at its deadline, even without a task-change event. */
export function useTaskScheduleClock(nextRunAt: string | null | undefined): number {
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  const now = Date.now();
  useEffect(() => {
    const deadline = nextRunAt ? Date.parse(nextRunAt) : NaN;
    if (!Number.isFinite(deadline) || deadline <= now) return;
    const timer = window.setTimeout(refresh, Math.max(0, Math.min(deadline - Date.now() + 1, 2_147_483_647)));
    return () => window.clearTimeout(timer);
  }, [nextRunAt, revision, now]);
  return now;
}
