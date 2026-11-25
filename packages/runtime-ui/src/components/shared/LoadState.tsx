import { useEffect, useRef, useState } from 'react';
import { reportLoadFailure, type FailureIds } from '../../utils/failureLog';

/** How long anything may show "Loading…" before it must say so and offer Retry. */
export const LOAD_DEADLINE_MS = 10_000;

/**
 * A loading state with a deadline, in place: no spinner sits forever.
 *
 *   data-load-state="loading"  role="status"  still inside its deadline
 *   data-load-state="failed"   role="alert"   the read failed (`error`) or the deadline passed;
 *                                             the reason and a Retry control replace the label
 *
 * The loaded content that replaces this carries data-load-state="ready" (set by its owner).
 * Each failure writes one `[aglit-load-failed] {...}` console line (utils/failureLog.ts).
 * Give it a container with a fixed or reserved size so the change never moves the layout.
 * A load that finishes after its deadline still wins: the owner swaps this out as usual.
 */
export function LoadState({
  what, label = 'Loading…', error, onRetry, retryLabel = 'Retry', deadlineMs = LOAD_DEADLINE_MS,
  timeoutMessage, quiet = false, ids, className = '', loadingClassName = '',
}: {
  /** Stable name of what is loading, for the console line and data-load-what: "dock-chat". */
  what: string;
  label?: string;
  /** A known failure. Shown at once, without waiting for the deadline. */
  error?: string | null;
  onRetry?: () => void;
  retryLabel?: string;
  deadlineMs?: number;
  /** What to say when the deadline passes with no answer. */
  timeoutMessage?: string;
  /** Show nothing while loading (the label stays readable to assistive tools). */
  quiet?: boolean;
  /** Ids for the console line only. */
  ids?: FailureIds;
  className?: string;
  loadingClassName?: string;
}) {
  const [attempt, setAttempt] = useState(0);
  const [expired, setExpired] = useState(false);
  const startedAt = useRef(Date.now());
  useEffect(() => {
    startedAt.current = Date.now();
    setExpired(false);
    if (error) return;
    const timer = window.setTimeout(() => setExpired(true), deadlineMs);
    return () => window.clearTimeout(timer);
  }, [attempt, deadlineMs, error]);

  const seconds = Math.round(deadlineMs / 1000);
  const failed = Boolean(error) || expired;
  const reason = error || (expired ? timeoutMessage || `No answer after ${seconds} seconds. Still trying.` : '');
  const idsRef = useRef(ids);
  idsRef.current = ids;
  useEffect(() => {
    if (!failed) return;
    reportLoadFailure({ what, reason: error || `No answer after ${seconds} seconds`,
      waitedMs: Date.now() - startedAt.current, ...idsRef.current });
    // One line per failure: a new attempt or a different reason reports again.
  }, [failed, error, what, seconds, attempt]);

  if (!failed) {
    return <div role="status" data-load-state="loading" data-load-what={what} className={className}>
      <span className={quiet ? 'sr-only' : loadingClassName}>{label}</span>
    </div>;
  }
  return <div role="alert" data-load-state="failed" data-load-what={what} data-load-reason={error ? 'error' : 'deadline'} className={className}>
    <p className="max-w-sm break-words text-sm text-[var(--aglit-color-secondary)]">{reason}</p>
    {onRetry && <button type="button"
      className="min-h-10 rounded-full border border-[var(--aglit-color-border)] px-4 py-2 text-sm font-medium text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500"
      onClick={() => { setAttempt(count => count + 1); onRetry(); }}>{retryLabel}</button>}
  </div>;
}
