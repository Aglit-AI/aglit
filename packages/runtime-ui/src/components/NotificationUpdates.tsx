import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { PushNotificationAuditRecord } from '@aglit-ai/types';

import { createDesktopPublicApiClient } from '../lib/publicApiClient';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useTaskQueryIdentity } from '../hooks/useTaskQueryIdentity';
import { VirtualList } from './shared/VirtualList';

const client = createDesktopPublicApiClient();
const button = 'min-h-10 rounded-lg border border-neutral-300 px-3 py-2 text-xs font-medium hover:enabled:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

/** Reads the authenticated user's durable history; All never widens its authorization. */
export function NotificationUpdates() {
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const [filter, setFilter] = useState<'participants' | 'all'>('participants');
  const identity = useTaskQueryIdentity();
  const history = useInfiniteQuery({
    queryKey: ['notification-updates', identity.key, account, filter],
    initialPageParam: undefined as string | undefined,
    enabled: identity.ready && Boolean(account),
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: 'always',
    queryFn: async ({ pageParam }) => {
      const page = await client.invoke('/users/me/push/notifications', {
        limit: 25, scope: filter, ...(pageParam ? { before: pageParam } : {}),
      });
      if (!page.success || !Array.isArray(page.notifications) ||
          !(page.nextCursor === null || typeof page.nextCursor === 'string'))
        throw new Error('Notification history could not be loaded.');
      return { records: page.notifications as PushNotificationAuditRecord[], nextCursor: page.nextCursor as string | null };
    },
    getNextPageParam: page => page.nextCursor ?? undefined,
  });
  const visible = identity.ready && account
    ? [...new Map((history.data?.pages.flatMap(page => page.records) ?? []).map(row => [row.id, row])).values()]
    : [];
  const loading = history.isFetching;
  const error = history.error ? 'Updates are temporarily unavailable. Try again.' : '';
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
        <button type="button" className={button} disabled={loading} onClick={() => void history.refetch()}>Refresh</button>
      </div>
      <p className="text-xs leading-5 text-neutral-500">
        {filter === 'participants' ? 'Notifications sent to you for chats you participate in.' : 'All notifications sent to you, including account and security updates.'} History is retained for 30 days.
      </p>
      {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm"><p>{error}</p><button type="button" className={button} disabled={loading} onClick={() => void history.refetch()}>Try again</button></div>}
      {loading && visible.length === 0 && <p role="status" className="text-sm text-neutral-500">Loading updates…</p>}
      {!loading && !error && visible.length === 0 && <p className="py-8 text-center text-sm text-neutral-500">No updates yet.</p>}
      <VirtualList items={visible} itemKey={row => row.id} estimatedHeight={130}>
        {row => {
          const target = row.attention;
          const href = target ? `/employees/${encodeURIComponent(target.employeeId)}/chats/${encodeURIComponent(target.sessionId)}?deviceId=${encodeURIComponent(target.deviceId)}` : null;
          return <div className="space-y-2 border-b border-neutral-200 py-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 className="min-w-0 break-words text-sm font-semibold">{row.title || 'Notification'}</h3>
              <time className="text-xs text-neutral-500" dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>
            </div>
            {row.body && <p className="whitespace-pre-wrap break-words text-sm leading-6 text-neutral-600">{row.body}</p>}
            {href && <a className="inline-block py-1 text-xs font-medium underline" href={href}>Open chat</a>}
          </div>;
        }}
      </VirtualList>
      {history.hasNextPage && <button type="button" className={button} disabled={loading} onClick={() => void history.fetchNextPage()}>Load older updates</button>}
    </div>
  );
}
