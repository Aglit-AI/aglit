import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { runtimeAPI } from '../../api/runtime-api';
import { HoverScrollTitle } from '../chat/shared/HoverScrollTitle';
import { LiquidGlass } from '../glass/LiquidGlass';
import type { ChatScope } from './ChatScreenStage';

export const notificationHeadlineClass = 'whitespace-pre-wrap break-words text-sm font-semibold leading-snug text-[var(--aglit-color-text)]';
export const notificationBodyClass = 'break-words text-sm leading-6 text-[var(--aglit-color-text)]';
export const notificationCaptionClass = 'text-xs text-[var(--aglit-color-secondary)]';

export const NotificationHeaderContext = createContext<HTMLElement | null>(null);

export function NotificationCardShell({ children }: { children: ReactNode }) {
  return <LiquidGlass className={`aglit-card-enter min-w-0 space-y-3 rounded-[1.4rem] p-4 ${notificationBodyClass}`}>{children}</LiquidGlass>;
}

const validTime = (value: unknown): string | undefined => {
  const date = value instanceof Date ? value : typeof value === 'string' || typeof value === 'number' ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
};
export function notificationAgeLabel(at: string | number | undefined, now = Date.now()) {
  const time = validTime(at);
  if (!time) return null;
  const minutes = Math.floor(Math.max(0, now - Date.parse(time)) / 60_000);
  return minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1_440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1_440)}d ago`;
}

/** Exact time is available on hover, keyboard activation, tap and long press. */
function NotificationTime({ at, loading }: { at?: string; loading?: boolean }) {
  const [now, setNow] = useState(Date.now);
  const [expanded, setExpanded] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => { const interval = setInterval(() => setNow(Date.now()), 60_000); return () => { clearInterval(interval); clearTimeout(timer.current); }; }, []);
  const longPressed = useRef(false);
  const exact = at ? new Date(at).toLocaleString() : loading ? 'Loading timestamp…' : 'Timestamp unavailable';
  return <span className="relative shrink-0">
    <button type="button" title={exact} aria-label={exact} aria-expanded={expanded}
      className={`${notificationCaptionClass} min-h-7 rounded whitespace-nowrap tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aglit-color-focus)]`}
      onClick={() => { if (!longPressed.current) setExpanded(value => !value); longPressed.current = false; }} onBlur={() => setExpanded(false)}
      onKeyDown={event => { if (event.key === 'Escape') setExpanded(false); }}
      onPointerDown={() => { longPressed.current = false; timer.current = setTimeout(() => { longPressed.current = true; setExpanded(true); }, 500); }}
      onPointerUp={() => clearTimeout(timer.current)} onPointerCancel={() => clearTimeout(timer.current)} onPointerLeave={() => clearTimeout(timer.current)}>
      <time dateTime={at}>{notificationAgeLabel(at, now) || (loading ? 'Loading time…' : 'Time unavailable')}</time>
    </button>
    {expanded && <span role="status" className="absolute left-0 top-full z-10 w-max max-w-64 rounded-lg border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] p-2 text-xs text-[var(--aglit-color-text)] shadow-lg">{exact}</span>}
  </span>;
}

/** All attention types place time on the same row as status and identity. */
export function NotificationCardHeader({ title, status, at, scope, identity, error, attributes }: {
  title: ReactNode; status: string; at?: string; scope?: ChatScope & { employeeName?: string }; identity?: string; error?: string; attributes?: Record<string, string | number | undefined>;
}) {
  const chat = useQuery({
    queryKey: ['notification-header', scope?.deviceId, scope?.employeeId, scope?.sessionId],
    enabled: Boolean(scope), staleTime: 60_000, retry: false,
    queryFn: async ({ signal }) => {
      const response = await runtimeAPI.instance.getChat(scope!.sessionId, scope!.employeeId,
        { includeMessages: false, includeToolExecutions: false }, scope!.deviceId,
        { signal, timeoutMs: 8_000, revalidateAuthorization: true });
      if (response.success === false || response.conversation?.id !== scope!.sessionId) throw new Error('Chat metadata unavailable.');
      return response.conversation;
    },
  });
  const context = chat.data?.sessionContext;
  const model = context?.providerSettings?.chatModel;
  const effort = context?.reasoningEffortOverride ?? context?.providerSettings?.reasoningEffort;
  const effortLabel = effort === 'xhigh' ? 'Extra high' : effort && effort.charAt(0).toUpperCase() + effort.slice(1);
  const employee = scope?.employeeName?.trim() || chat.data?.agentName?.trim();
  const time = validTime(at) ?? validTime(chat.data?.lastActivity) ?? validTime(chat.data?.startTime);
  const employeeUnavailable = !identity && !employee && scope && (chat.isLoading ? 'Loading employee…' :
    chat.isError ? 'Couldn’t load the linked chat’s employee details' : 'The linked chat did not include an employee name');
  const metadata = [status, identity || [employee, model, effortLabel].filter(Boolean).join(' · ')].filter(Boolean).join(' · ');
  const headerSlot = useContext(NotificationHeaderContext);
  const header = <header className="space-y-1" {...attributes}>
    <div className="min-w-0 truncate text-sm font-semibold">{title}</div>
    <div className={`${notificationCaptionClass} flex min-w-0 items-center gap-1.5`}>
      <NotificationTime at={time} loading={chat.isLoading} />
      <span aria-hidden="true">·</span>
      <HoverScrollTitle className="flex-1" label={metadata} tapToScroll>{metadata}</HoverScrollTitle>
    </div>
    {employeeUnavailable && <p className={notificationCaptionClass}>{employeeUnavailable}</p>}
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
  </header>;
  return headerSlot ? createPortal(header, headerSlot) : header;
}
