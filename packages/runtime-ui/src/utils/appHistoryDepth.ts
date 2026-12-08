/**
 * Each in-app history entry carries its depth: how many app pages sit behind it
 * in this tab. A Back control can then step back to the real previous page, and
 * only fall back to a fixed page when the app was opened straight on this one.
 */
const DEPTH_KEY = 'aglitHistoryDepth';

const currentDepth = (): number => {
  if (typeof window === 'undefined') return 0;
  const depth = Number((window.history.state as Record<string, unknown> | null)?.[DEPTH_KEY]);
  return Number.isFinite(depth) && depth > 0 ? depth : 0;
};

/** History state for a new entry pushed on top of the current one. */
export function withNextHistoryDepth<T extends object>(state: T): T & { [DEPTH_KEY]: number } {
  return { ...state, [DEPTH_KEY]: currentDepth() + 1 };
}

/** How many app pages sit behind the current history entry. */
export function getAppHistoryDepth(): number {
  return currentDepth();
}

/** True when an earlier page of this app is behind the current history entry. */
export function canGoBackInApp(): boolean {
  return currentDepth() > 0;
}
