import { memo, useEffect, useRef, useState } from 'react';
import { taskCardCopy } from './tasks/taskCardCopy';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { buildEmployeeChatPath, RuntimeApiEndpoint, type RuntimeApi, type PushNotificationAuditRecord } from '@aglit-ai/types';

import {
  getNativeRemoteDeviceId, hasNativeNotificationPresentation, isNativeRemoteSessionContext, requestNativeNotificationPresentation,
} from '@aglit-ai/public-api-client/browser-native-bootstrap';

import { runtimeAPI } from '../api/runtime-api';
import { localDeviceId } from '../api/local-device-transport';
import { CONSOLE_LIST_PAGE_SIZE } from '../constants/listPagination';

import { createDesktopPublicApiClient } from '../lib/publicApiClient';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { VirtualList } from './shared/VirtualList';
import { ExpandableText } from './shared/ExpandableText';
import { ExpandableSecureImage } from './shared/ExpandableSecureMedia';
import { useTaskQueryIdentity } from '../hooks/useTaskQueryIdentity';
import { NotificationChatLink } from './NotificationChatLink';
import { NotificationOriginalAsk } from './notifications/NotificationOriginalAsk';
import { isSessionProofImagePath } from '../utils/sessionAssetPath';

const client = createDesktopPublicApiClient();
const button = 'min-h-10 rounded-lg border border-[var(--aglit-color-border)] px-3 py-2 text-xs font-medium hover:enabled:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aglit-color-focus)] disabled:opacity-50';

const privatePushBody = 'Open Aglit to view this notification.';
const notificationTitle: Record<PushNotificationAuditRecord['type'], string> = {
  sign_in_requested: 'Sign-in request',
  tool_approval_required: 'Approval requested',
  task_clarification_required: 'Reply requested',
  task_created: 'Task created',
  task_updated: 'Task updated',
  agent_message: 'New message',
  session_completed: 'Chat completed',
  session_error: 'Chat error',
  todo_completed: 'To-do completed',
  todo_cancelled: 'To-do cancelled',
  team_invitation_sent: 'Team invitation',
};

async function loadPresentation(row: PushNotificationAuditRecord, signal: AbortSignal) {
  const target = row.attention;
  if (!target?.eventId) return;
  const { deviceId, employeeId, sessionId, eventId } = target;
  // A native WebView can sign requests for the selected computer. Its native
  // notification bridge can also reach other verified originating computers.
  const useNativeRead = isNativeRemoteSessionContext() && deviceId !== localDeviceId() &&
    (hasNativeNotificationPresentation() || deviceId !== getNativeRemoteDeviceId());
  const content = (useNativeRead
    ? await requestNativeNotificationPresentation({ deviceId, signal }, { operation: 'presentation', employeeId, sessionId, eventId })
    : await runtimeAPI.instance.requestEndpoint(RuntimeApiEndpoint.GET_CHAT_NOTIFICATION_PRESENTATION, {
        input: { deviceId, employeeId, sessionId, eventId },
        transport: 'http',
        signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
      })) as Partial<RuntimeApi.GetChatNotificationPresentationOutput> | null;
  if (typeof content?.title === 'string' && typeof content.body === 'string') {
    const { title, body, imageAssetUri } = content;
    return { title, body, ...(typeof imageAssetUri === 'string' ? { imageAssetUri } : {}) };
  }
}

/** Reads the authenticated user's durable history and resolves private text on its owning device. */
export function NotificationUpdates() {
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const [filter, setFilter] = useState<'participants' | 'all'>('all');
  const identity = useTaskQueryIdentity();
  const history = useInfiniteQuery({
    queryKey: ['notification-updates', identity.key, account, filter],
    initialPageParam: undefined as string | undefined,
    enabled: identity.ready && Boolean(account),
    staleTime: Infinity,
    refetchOnWindowFocus: 'always',
    gcTime: Infinity,
    refetchOnMount: 'always',
    queryFn: async ({ pageParam }) => {
      const page = await client.invoke('/users/me/push/notifications', {
        limit: CONSOLE_LIST_PAGE_SIZE, scope: filter, ...(pageParam ? { before: pageParam } : {}),
      });
      if (!page.success || !Array.isArray(page.notifications) ||
          !(page.nextCursor === null || typeof page.nextCursor === 'string'))
        throw new Error('Notification history could not be loaded.');
      return { records: page.notifications as PushNotificationAuditRecord[], nextCursor: page.nextCursor as string | null };
    },
    getNextPageParam: page => page.nextCursor ?? undefined,
  });
  // Coalesce live attention while Updates is mounted. Do not poll idle chats.
  const refreshHistory = history.refetch;
  useEffect(() => {
    if (!identity.ready || !account) return;
    let timer: number | undefined;
    const refresh = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void refreshHistory({ cancelRefetch: false });
      }, 600);
    };
    window.addEventListener('aglit:task-notification', refresh);
    return () => {
      window.removeEventListener('aglit:task-notification', refresh);
      window.clearTimeout(timer);
    };
  }, [identity.ready, identity.key, account, filter, refreshHistory]);
  const visible = identity.ready && account
    ? [...new Map((history.data?.pages.flatMap(page => page.records) ?? [])
      // Legacy redacted events without an original chat cannot resolve any content.
      .filter(row => row.body !== privatePushBody || Boolean(row.attention))
      .map(row => [row.id, row])).values()]
    : [];
  const loading = history.isFetching;
  const { fetchNextPage, hasNextPage, isFetchNextPageError, isError } = history;
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = sentinel.current;
    if (!target || !hasNextPage || loading || isError) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        void fetchNextPage({ cancelRefetch: false });
      }
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, loading, isError, identity.key, account, filter]);
  return (
    <div className="space-y-4">
      <label className="flex items-center gap-2 text-xs font-medium">
        Show
        <select className="min-h-10 rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-3 text-sm"
          aria-label="Filter notifications" value={filter}
          onChange={event => setFilter(event.target.value as 'participants' | 'all')}>
          <option value="participants">Participating chats</option>
          <option value="all">All notifications</option>
        </select>
      </label>
      {isError && !isFetchNextPageError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm"><p>Updates are temporarily unavailable.</p><button type="button" className={button} disabled={loading} onClick={() => void history.refetch()}>Try again</button></div>}
      {loading && visible.length === 0 && <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">Loading updates…</p>}
      {!loading && !isError && !hasNextPage && visible.length === 0 && <p className="py-8 text-center text-sm text-[var(--aglit-color-secondary)]">No updates yet.</p>}
      <VirtualList items={visible} itemKey={row => row.id} estimatedHeight={130}>
        {row => <NotificationRow row={row} identityKey={identity.key} account={account} />}
      </VirtualList>
      {hasNextPage && <div ref={sentinel} className="h-px" aria-hidden="true" />}
      {history.isFetchingNextPage && visible.length > 0 && <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">Loading older updates…</p>}
      {isFetchNextPageError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm"><p>Older updates could not be loaded.</p><button type="button" className={button} disabled={loading} onClick={() => void fetchNextPage({ cancelRefetch: false })}>Try again</button></div>}
    </div>
  );
}

const NotificationRow = memo(function NotificationRow({ row, identityKey, account }: { row: PushNotificationAuditRecord; identityKey: string; account: string | null }) {
  const presentation = useQuery({
    queryKey: ['notification-presentation', identityKey, account, row.id, row.attention],
    enabled: Boolean(row.attention?.eventId),
    staleTime: 5 * 60_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    retryOnMount: true,
    queryFn: async ({ signal }): Promise<RuntimeApi.GetChatNotificationPresentationOutput | null> =>
      (await loadPresentation(row, signal)) ?? null,
  });
          const target = row.attention;
          const href = target ? buildEmployeeChatPath(target.employeeId, target) : null;
          const details = presentation.data;
          const redacted = row.body === privatePushBody;
          const title = details?.title ?? (redacted ? notificationTitle[row.type] : row.title);
          const needsAppUpdate = (presentation.error as { status?: number } | null)?.status === 426;
          const body = details?.body ?? (redacted
            ? (needsAppUpdate ? 'Update Aglit to view notification details from other computers.'
              : presentation.isFetching ? 'Loading notification details…'
                : 'Notification details are unavailable on the original device.')
            : row.body);
          const statusCopy = taskCardCopy(body ?? '') ?? taskCardCopy(title ?? '');
          const image = details?.imageAssetUri ?? (redacted ? undefined : row.imageUrl);
          const imageSrc = typeof image === 'string' && target && image.startsWith(`/session-assets/${encodeURIComponent(target.employeeId)}/${encodeURIComponent(target.sessionId)}/`) &&
            !/[?#]/.test(image)
            ? `${image}?deviceId=${encodeURIComponent(target.deviceId)}`
            : !redacted && typeof image === 'string' && image.startsWith('https://') ? image : undefined;
          const proof = imageSrc && isSessionProofImagePath(imageSrc) ? imageSrc : undefined;
          const content = <>
            {proof && <ExpandableSecureImage src={proof} alt="Notification proof" dialogTitle={title}
              thumbnailMode="contain" containerClassName="my-2 w-full"
              className="block max-h-72 w-full rounded-lg object-contain" />}
            <div className="space-y-0.5">
              <h3 className="min-w-0 break-words text-xs font-medium text-[var(--aglit-color-secondary)]">{statusCopy ? 'Task update' : title || 'Notification'}</h3>
              <time className="block text-xs text-[var(--aglit-color-secondary)]" title={new Date(row.createdAt).toLocaleString()} dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
            </div>
            {target && <div className="mt-1.5 empty:hidden"><NotificationOriginalAsk scope={target} /></div>}
            {presentation.isError && !needsAppUpdate && <button type="button" className={`${button} mt-2`} disabled={presentation.isFetching}
              onClick={() => void presentation.refetch()}>Try loading details again</button>}
            {statusCopy && <div className="mt-1 break-words text-sm leading-5">
              <p>{statusCopy.outcome}</p>
              <details>
                <summary className="cursor-pointer">Details</summary>
                <p className="whitespace-pre-wrap">{[title, body].filter(Boolean).join('\n')}</p>
              </details>
              <p>{statusCopy.next}</p>
            </div>}
            {((!statusCopy && body) || (imageSrc && !proof)) && <ExpandableText text={statusCopy ? '' : body} title={statusCopy ? 'Task update' : title || 'Notification'} image={imageSrc && !proof ? { src: imageSrc, alt: 'Notification proof' } : undefined} className="mt-1 text-sm leading-5 text-[var(--aglit-color-text)]">

            </ExpandableText>}
            {imageSrc && isSessionProofImagePath(imageSrc) && <a href={imageSrc} target="_blank" rel="noreferrer"
              className="inline-block py-2 text-sm underline">Open proof image</a>}
          </>;
          return <div className="border-b border-[var(--aglit-line-soft)]">
            {href ? (
              <div className="py-3">
                <div className="mb-1"><NotificationChatLink deviceId={target!.deviceId} employeeId={target!.employeeId}
                  sessionId={target!.sessionId} taskId={target!.taskId} taskName={target!.taskName} ticketId={target!.ticketId} href={href} /></div>
                {content}

              </div>
            ) : <div className="px-2 py-3">{content}</div>}
          </div>;
});
