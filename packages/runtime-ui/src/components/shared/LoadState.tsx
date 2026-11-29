import { useEffect, useRef } from 'react';
import { reportLoadFailure, type FailureIds } from '../../utils/failureLog';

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
    if (!error) return;
    reportLoadFailure({ what, reason: error, waitedMs: Date.now() - startedAt.current, ...idsRef.current });
  }, [error, what]);

  if (!error) {
    return <div role={monitor ? 'status' : undefined} aria-label={monitor ? 'Loading chat' : undefined} data-load-state="loading" data-load-what={what} className={className}>
      <div aria-hidden="true" className="mx-auto flex w-full max-w-lg flex-col gap-5">
        <div className="aglit-skeleton-bar h-8 w-2/5 self-end rounded-2xl" />
        <div className="flex flex-col gap-2">
          <div className="aglit-skeleton-bar h-3 w-4/5" />
          <div className="aglit-skeleton-bar h-3 w-3/5" />
        </div>
      </div>
    </div>;
  }
  return <div role="alert" data-load-state="failed" data-load-what={what} data-load-reason="error" className={className}>
    <p className="max-w-sm break-words text-sm text-[var(--aglit-color-secondary)]">{error}</p>
    {onRetry && <button type="button"
      className="min-h-10 rounded-full border border-[var(--aglit-color-border)] px-4 py-2 text-sm font-medium text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500"
      onClick={onRetry}>{retryLabel}</button>}
  </div>;
}
