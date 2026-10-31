import { type ReactNode, useId } from 'react';

import type { PushNotificationAuditRecord } from '@aglit-ai/types';

const outcomeLabels: Record<PushNotificationAuditRecord['outcome'], string> = {
  delivered: 'Delivered',
  partially_delivered: 'Partially delivered',
  failed: 'Failed',
  suppressed: 'Suppressed',
  no_devices: 'No devices',
};

export interface NotificationHistoryPanelProps {
  /** Already authorized records in the caller's canonical order. This component does not filter recipients. */
  records: readonly PushNotificationAuditRecord[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onOpen?: (record: PushNotificationAuditRecord) => void;
  /** The caller renders the genuine source image with its existing authenticated media component.
   * Called only for a record with imageUrl; no substitute or latest-frame media is synthesized.
   */
  renderMedia?: (record: PushNotificationAuditRecord) => ReactNode;
}

/** Shared web/mobile presentation only. Retrieval, authorization, media resolution and routing stay upstream. */
export function NotificationHistoryPanel({
  records,
  loading = false,
  error = null,
  onRetry,
  onOpen,
  renderMedia,
}: NotificationHistoryPanelProps) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} aria-busy={loading} className="min-w-0 text-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-sm font-semibold">
          Notification history
        </h2>
        {records.length > 0 && (
          <span className="rounded-full bg-slate-800 px-2.5 py-1 text-xs text-slate-300">
            {records.length} {records.length === 1 ? 'notification' : 'notifications'}
          </span>
        )}
      </div>
      {loading && (
        <p role="status" className="mt-3 text-sm text-slate-400">
          Loading notification history…
        </p>
      )}
      {error && (
        <div className="mt-3 rounded-lg border border-red-400/30 bg-red-500/10 p-3">
          <p role="alert" className="break-words text-sm text-red-200">
            {error}
          </p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={loading}
              className="mt-2 min-h-11 rounded-lg border border-slate-600 px-3 text-sm text-slate-100 hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-50"
            >
              Retry notification history
            </button>
          )}
        </div>
      )}
      {!loading && !error && records.length === 0 && (
        <p
          role="status"
          className="mt-4 rounded-lg border border-slate-700/60 bg-slate-900/40 p-4 text-sm text-slate-400"
        >
          No notification activity yet.
        </p>
      )}
      {records.length > 0 && (
        <ul aria-label="Notification history" className="mt-4 list-none space-y-3 p-0">
          {records.map(record => {
            const date = new Date(record.createdAt);
            const validDate = Number.isFinite(date.getTime());
            const outcomeClass =
              record.outcome === 'delivered'
                ? 'bg-emerald-500/15 text-emerald-300'
                : record.outcome === 'failed' || record.outcome === 'no_devices'
                  ? 'bg-red-500/15 text-red-300'
                  : 'bg-amber-500/15 text-amber-300';
            return (
              <li
                key={record.id}
                className="min-w-0 rounded-xl border border-slate-700/60 bg-slate-900/40 p-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h3 className="min-w-0 flex-1 basis-40 break-words text-sm font-medium [overflow-wrap:anywhere]">
                    {record.title}
                  </h3>
                  <span className={`max-w-full rounded-full px-2 py-1 text-xs ${outcomeClass}`}>
                    {outcomeLabels[record.outcome]}
                  </span>
                </div>
                <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-300 [overflow-wrap:anywhere]">
                  {record.body}
                </p>
                {record.imageUrl && renderMedia && (
                  <div className="mt-3 min-w-0 overflow-hidden rounded-lg [&_img]:h-auto [&_img]:max-w-full [&_video]:max-w-full">
                    {renderMedia(record)}
                  </div>
                )}
                <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs leading-5 text-slate-400">
                  {validDate ? (
                    <time dateTime={record.createdAt}>{date.toLocaleString()}</time>
                  ) : (
                    <span>Time unavailable</span>
                  )}
                  <span>{record.deliveredCount} delivered</span>
                  <span>
                    {record.attempts.length} device{' '}
                    {record.attempts.length === 1 ? 'attempt' : 'attempts'}
                  </span>
                </div>
                {onOpen && record.attention && (
                  <button
                    type="button"
                    onClick={() => onOpen(record)}
                    aria-label={`Open notification: ${record.title}`}
                    className="mt-3 min-h-11 rounded-lg border border-slate-600 px-3 text-sm text-sky-200 hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
                  >
                    Open conversation
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
