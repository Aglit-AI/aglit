import { useEffect, useRef } from 'react';
import { reportLoadFailure, type FailureIds } from '../../utils/failureLog';

export const LOAD_DEADLINE_MS = 10_000;

/** A slow read remains loading. Only a failure reported by the loader shows Retry. */
export function LoadState({
  what, error, onRetry, retryLabel = 'Retry', monitor = true, ids, className = '',
}: {
  what: string;
  error?: string | null;
  onRetry?: () => void;
  retryLabel?: string;
  monitor?: boolean;
  ids?: FailureIds;
  className?: string;
}) {
  const startedAt = useRef(Date.now());
  const idsRef = useRef(ids);
  idsRef.current = ids;
  useEffect(() => {
    if (!monitor && !error) return;
    if (error) {
      reportLoadFailure({ what, reason: error, waitedMs: Date.now() - startedAt.current, ...idsRef.current });
      return;
    }
    startedAt.current = Date.now();
    const timer = window.setTimeout(() => {
      reportLoadFailure({
        what,
        reason: `No answer after ${LOAD_DEADLINE_MS / 1000} seconds`,
        waitedMs: Date.now() - startedAt.current,
        ...idsRef.current,
      });
    }, LOAD_DEADLINE_MS);
    return () => window.clearTimeout(timer);
  }, [error, monitor, what]);

  if (!error) {
    return <div role={monitor ? 'status' : undefined} data-load-state="loading" data-load-what={what} className={className}>
      Loading chat…
    </div>;
  }
  return <div role="alert" data-load-state="failed" data-load-what={what} data-load-reason="error" className={className}>
    <p className="max-w-sm break-words text-sm text-[var(--aglit-color-secondary)]">{error}</p>
    {onRetry && <button type="button"
      className="min-h-10 rounded-full border border-[var(--aglit-color-border)] px-4 py-2 text-sm font-medium text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500"
      onClick={onRetry}>{retryLabel}</button>}
  </div>;
}
