import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Globe, Monitor, RefreshCw, TriangleAlert } from 'lucide-react';
import { buildEmployeeChatPath, type ProviderModelSettings } from '@aglit-ai/types';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { NotificationChatTitleLink } from '../NotificationChatLink';
import { ChatModelFields, saveChatModelSelection } from '../chat/shared/ChatModelPicker';
import { alertLabels, connectionKey, readAlert, scanAlerts, type ChatAlert } from './chatAlertData';

const icons = { browser_disconnected: Globe, desktop_disconnected: Monitor, provider_error: TriangleAlert };
const button = 'min-h-10 rounded-lg border border-[var(--aglit-color-border)] px-3 text-sm font-medium disabled:opacity-50 hover:enabled:bg-[var(--aglit-color-raised)]';
const muted = 'text-xs text-[var(--aglit-color-secondary)]';
const groupKey = (row: ChatAlert) => JSON.stringify([row.deviceId, row.employeeId]);

export function ChatAlerts({ onOpen }: { onOpen: () => void }) {
  const identity = useTaskQueryIdentity();
  if (!identity.ready) return <p role="status" className="p-4">Connecting to your computers…</p>;
  return <AlertList key={identity.key} scope={identity.key} onOpen={onOpen} />;
}

function AlertList({ scope, onOpen }: { scope: string; onOpen: () => void }) {
  const [selection, setSelection] = useState<string[]>([]);
  const [model, setModel] = useState<ProviderModelSettings>();
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const scan = useInfiniteQuery({
    queryKey: ['chat-alerts', scope],
    initialPageParam: 0,
    getNextPageParam: (page: Awaited<ReturnType<typeof scanAlerts>>) => page.next,
    queryFn: ({ signal, pageParam }) => scanAlerts(pageParam, signal),
    retry: false, refetchOnWindowFocus: false, gcTime: 0,
  });
  const pages = scan.data?.pages ?? [];
  const checked = pages.reduce((sum, page) => sum + page.checked - page.missed, 0);
  const partial = pages.some(page => page.partial || page.missed);
  const rows = [...new Map(pages.flatMap(page => page.alerts.map(row => [row.key, row] as const))).values()];
  const eligible = rows.filter(row => row.expired && row.editable && outcomes[row.key] !== 'Switched');
  const selected = eligible.filter(row => selection.includes(row.key));
  const first = selected[0];
  const group = first && groupKey(first);
  const related = eligible.filter(row => groupKey(row) === group);
  const busy = saving || scan.isFetching;
  function select(keys: string[]) {
    if (!keys.length || !first) setModel(undefined);
    setSelection(keys);
  }
  async function switchModels() {
    if (busy || !model?.chatProvider || !model.chatModel || !first) return;
    setSaving(true);
    for (const row of selected) {
      if (!active.current) break;
      let outcome = 'Chat changed. Refresh to review.';
      try {
        const current = await readAlert(row);
        if (!active.current) break;
        if (current?.editable && current.expired && current.key === row.key && groupKey(row) === group) {
          if (connectionKey(model) === connectionKey(current.settings)) {
            outcome = 'Choose a different account or model.';
          } else {
            await saveChatModelSelection(row.employeeId, row.deviceId, row.sessionId, model);
            outcome = 'Switched';
          }
        }
      } catch { outcome = 'Could not verify or switch. Open the chat to check.'; }
      setOutcomes(previous => ({ ...previous, [row.key]: outcome }));
    }
    select([]);
    setSaving(false);
  }

  return <section className="space-y-3 px-4 pb-5 pt-3" aria-label="Chat alerts">
    <div className="flex items-center justify-between gap-3">
      <div><h3 className="text-sm font-semibold">Recent chat failures</h3>
        <p className={muted} role="status">{scan.isFetching ? 'Checking recent chats…' :
          scan.data ? `${rows.length} alerts across ${checked} checked chats` : ''}</p>
      </div>
      <button type="button" className={button} disabled={busy} onClick={() => { select([]); void scan.refetch(); }}>
        <RefreshCw className="mr-1 inline h-4 w-4" /> Refresh
      </button>
    </div>
    {scan.isError && <p role="alert">Couldn’t load recent chats. Refresh to retry.</p>}
    {partial && <p role="status" className={muted}>Some computers or chats couldn’t be checked. Refresh to retry.</p>}
    {scan.data && !rows.length && <p className="py-4 text-sm">No provider or connection failures found in the chats checked.</p>}
    {eligible.length > 0 && <p className={muted}>Select chats with expired sign-ins to switch accounts or models. Each computer and employee has its own available accounts.</p>}
    {rows.map(row => {
      const Icon = icons[row.kind];
      return <article key={row.key} data-alert-type={row.kind} className="rounded-xl border border-[var(--aglit-color-border)] p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2 font-medium"><Icon size={16} />
          {alertLabels[row.kind]}{row.expired && ' · Sign-in expired'}
          <span className={muted}>{new Date(row.time).toLocaleString()}</span>
        </div>
        <NotificationChatTitleLink label={row.title} href={buildEmployeeChatPath(row.employeeId, row)} onOpen={onOpen} />
        <p className={muted + " break-words"}>{[row.name, row.deviceName, row.settings?.chatModel].filter(Boolean).join(' · ')}</p>
        {eligible.includes(row) && <label className="flex min-h-11 cursor-pointer items-center gap-2">
          <input type="checkbox" disabled={busy || Boolean(group && groupKey(row) !== group)}
            checked={selection.includes(row.key)} aria-label={`Select ${row.title}`}
            onChange={event => select(event.target.checked ? [...selection, row.key] : selection.filter(key => key !== row.key))} />
          Switch account or model
        </label>}
        {outcomes[row.key] && <p role="status">{outcomes[row.key]}</p>}
      </article>;
    })}
    {first && <div className="space-y-2 rounded-xl border border-[var(--aglit-color-border)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-sm">{selected.length} selected</strong>
        <button type="button" disabled={busy} className={button} onClick={() => select(selected.length === related.length ? [] : related.map(row => row.key))}>
          {selected.length === related.length ? 'Clear selection' : `Select all ${related.length} for this employee`}
        </button>
      </div>
      <ChatModelFields key={group} employeeId={first.employeeId} deviceId={first.deviceId}
        disabled={busy} value={model} onChange={async next => setModel(next)} />
      <p className={muted}>Only switch stopped chats. If a chat starts while you switch, it may restart on the new model. Keep Alerts open until the changes finish.</p>
      <button type="button" className={button} disabled={busy || scan.isError || !model?.chatModel || !model.chatProvider} onClick={() => void switchModels()}>
        {saving ? 'Switching…' : `Switch ${selected.length} ${selected.length === 1 ? 'chat' : 'chats'}`}
      </button>
    </div>}
    {scan.hasNextPage && <button className={button} type="button" disabled={busy || Boolean(first)}
      onClick={() => void scan.fetchNextPage()}>Include older chats</button>}
  </section>;
}
