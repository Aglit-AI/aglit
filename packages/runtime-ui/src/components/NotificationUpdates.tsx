import { useCallback, useEffect, useRef, useState } from 'react';
import type { PushNotificationAuditRecord } from '@aglit-ai/types';

import { createDesktopPublicApiClient } from '../lib/publicApiClient';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';

const client = createDesktopPublicApiClient();
const button = 'min-h-10 rounded-lg border border-neutral-300 px-3 py-2 text-xs font-medium hover:enabled:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

/** Reads the authenticated user's durable history; All never widens its authorization. */
export function NotificationUpdates() {
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const [filter, setFilter] = useState<'participants' | 'all'>('all');
  const [records, setRecords] = useState<PushNotificationAuditRecord[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const inFlight = useRef(false);
  const load = useCallback(async (before?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const current = ++generation.current;
    setLoading(true);
    setError('');
    if (!before) { setRecords([]); setCursor(null); }
    try {
      const page = await client.invoke('/users/me/push/notifications', {
        limit: 25, scope: filter, ...(before ? { before } : {}),
      });
      if (generation.current !== current) return;
      if (!page.success || !Array.isArray(page.notifications) ||
          !(page.nextCursor === null || typeof page.nextCursor === 'string'))
        throw new Error('Notification history could not be loaded.');
      const incoming = page.notifications as PushNotificationAuditRecord[];
      setRecords(previous => [...new Map([...(before ? previous : []), ...incoming].map(row => [row.id, row])).values()]);
      setCursor(page.nextCursor);
    } catch {
      if (generation.current === current)
        setError('Updates are temporarily unavailable. Try again.');
    } finally {
      if (generation.current === current) { inFlight.current = false; setLoading(false); }
    }
  }, [filter, account]);
  useEffect(() => {
    void load();
    return () => { generation.current++; inFlight.current = false; };
  }, [load]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-xs font-medium">
          Show
          <select className="min-h-10 rounded-lg border border-neutral-300 bg-white px-3 text-sm"
            aria-label="Filter notifications" value={filter}
            onChange={event => setFilter(event.target.value as 'participants' | 'all')}>
            <option value="participants">Participating chats</option>
            <option value="all">All notifications</option>
          </select>
        </label>
        <button type="button" className={button} disabled={loading} onClick={() => void load()}>Refresh</button>
      </div>
      {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm"><p>{error}</p><button type="button" className={button} disabled={loading} onClick={() => void load(cursor ?? undefined)}>Try again</button></div>}
      {loading && <p role="status" className="text-sm text-neutral-500">Loading updates…</p>}
      {!loading && !error && records.length === 0 && <p className="py-8 text-center text-sm text-neutral-500">No updates yet.</p>}
      <ol className="divide-y divide-neutral-200">
        {records.map(row => {
          const target = row.attention;
          const href = target ? `/employees/${encodeURIComponent(target.employeeId)}/chats/${encodeURIComponent(target.sessionId)}?deviceId=${encodeURIComponent(target.deviceId)}` : null;
          const content = <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 className="min-w-0 break-words text-sm font-semibold text-neutral-950">{row.title || 'Notification'}</h3>
              <time className="text-xs text-neutral-500" dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>
            </div>
            {row.body && <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-neutral-600">{row.body}</p>}
          </>;
          return <li key={row.id}>
            {href ? (
              <a href={href} className="block rounded-lg px-2 py-3 hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-neutral-500">
                {content}
              </a>
            ) : <div className="px-2 py-3">{content}</div>}
          </li>;
        })}
      </ol>
      {cursor && <button type="button" className={button} disabled={loading} onClick={() => void load(cursor)}>Load older updates</button>}
    </div>
  );
}
