import { useCallback, useEffect, useRef, useState } from 'react';
import { buildEmployeeChatPath, RuntimeApiEndpoint, type RuntimeApi, type PushNotificationAuditRecord } from '@aglit-ai/types';

import { runtimeAPI } from '../api/runtime-api';

import { createDesktopPublicApiClient } from '../lib/publicApiClient';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { SecureImage } from './shared/SecureMedia';

const client = createDesktopPublicApiClient();
const button = 'min-h-10 rounded-lg border border-neutral-300 px-3 py-2 text-xs font-medium hover:enabled:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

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
  if (row.body !== privatePushBody || !target?.eventId) return;
  const content = await runtimeAPI.instance.requestEndpoint(RuntimeApiEndpoint.GET_CHAT_NOTIFICATION_PRESENTATION, {
    input: {
      deviceId: target.deviceId,
      employeeId: target.employeeId,
      sessionId: target.sessionId,
      eventId: target.eventId,
    },
    transport: 'http',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
  });
  if (typeof content?.title === 'string' && typeof content.body === 'string') return content;
}

/** Reads the authenticated user's durable history and resolves private text on its owning device. */
export function NotificationUpdates() {
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const [filter, setFilter] = useState<'participants' | 'all'>('all');
  const [records, setRecords] = useState<PushNotificationAuditRecord[]>([]);
  const [presentation, setPresentation] = useState<Record<string, RuntimeApi.GetChatNotificationPresentationOutput>>({});
  const [loadedAccount, setLoadedAccount] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const inFlight = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const load = useCallback(async (before?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const current = ++generation.current;
    const controller = new AbortController();
    pending.current = controller;
    setLoadedAccount(account);
    setLoading(true);
    setError('');
    if (!before) { setRecords([]); setPresentation({}); setCursor(null); }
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
      const queue = incoming.filter(row => row.body === privatePushBody && row.attention?.eventId);
      const readNext = async () => {
        while (queue.length && !controller.signal.aborted) {
          const row = queue.shift()!;
          try {
            const content = await loadPresentation(row, controller.signal);
            if (content && generation.current === current) {
              setPresentation(previous => ({ ...previous, [row.id]: content }));
            }
          } catch {
            // An offline device or expired proof keeps its exact original-chat link.
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, readNext));
    } catch {
      if (generation.current === current)
        setError('Updates are temporarily unavailable. Try again.');
    } finally {
      if (generation.current === current) { inFlight.current = false; setLoading(false); }
    }
  }, [filter, account]);
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
      pending.current?.abort();
      inFlight.current = false;
    };
  }, [load]);
  const visible = loadedAccount === account ? records : [];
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
      {!loading && !error && visible.length === 0 && <p className="py-8 text-center text-sm text-neutral-500">No updates yet.</p>}
      <ol className="divide-y divide-neutral-200">
        {visible.map(row => {
          const target = row.attention;
          const href = target ? buildEmployeeChatPath(target.employeeId, target) : null;
          const details = presentation[row.id];
          const redacted = row.body === privatePushBody;
          const title = details?.title || (redacted ? notificationTitle[row.type] : row.title);
          const body = details?.body || (redacted ? '' : row.body);
          const image = details?.imageAssetUri;
          const imageSrc = typeof image === 'string' && target && image.startsWith(`/session-assets/${encodeURIComponent(target.employeeId)}/${encodeURIComponent(target.sessionId)}/`) &&
            !/[?#]/.test(image)
            ? `${image}?deviceId=${encodeURIComponent(target.deviceId)}`
            : undefined;
          const content = <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 className="min-w-0 break-words text-sm font-semibold text-neutral-950">{title || 'Notification'}</h3>
              <time className="text-xs text-neutral-500" dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>
            </div>
            {body && <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-neutral-600">{body}</p>}
            {imageSrc && <SecureImage src={imageSrc} alt="Notification proof" loading="lazy"
              className="mt-2 max-h-60 max-w-full rounded-lg object-contain" />}
            {href && redacted && !details && <span className="mt-1 block text-sm text-neutral-600">Open original chat</span>}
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
