import { createContext, lazy, type ReactNode, Suspense, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { runtimeAPI } from '../../api/runtime-api';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import {
  getNativeRemoteDeviceId, hasNativeNotificationDeviceActions, isNativeRemoteSessionContext,
  requestNativeNotificationDeviceAction,
} from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { HoverScrollTitle } from '../chat/shared/HoverScrollTitle';
import { LiquidGlass } from '../glass/LiquidGlass';
import type { ChatScope } from './ChatScreenStage';
import { useNotificationTodo } from './ChatTodoButton';
import type { NotificationPreview } from '../approvalOversightModel';
import { NotificationOriginalAsk } from './NotificationOriginalAsk';
import { TodoChecklistButton } from '../chat/shared/TodoChecklistButton';

const TodoListDialog = lazy(() => import('../chat/shared/TodoListDialog').then(module => ({ default: module.TodoListDialog })));

/** The chat's to-do list, opened from the header line of its card. Absent when the chat has no to-dos. */
function HeaderTodos({ scope }: { scope: ChatScope & { taskId?: string } }) {
  const todo = useNotificationTodo(scope);
  const [open, setOpen] = useState(false);
  if (!todo) return null;
  return <span data-swipe-ignore className="inline-flex shrink-0 items-center">
    <TodoChecklistButton todos={todo.queuedMessages} taskId={todo.taskId} taskCompletionStatus={todo.taskCompletionStatus}
      expanded={open} sizeClass="h-7 w-7" iconSize={15} onClick={() => { setOpen(true); void todo.onOpenDialogRequest?.(); }} />
    {open && <Suspense fallback={null}><TodoListDialog isOpen onClose={() => setOpen(false)} todos={todo.queuedMessages} {...todo.dialogProps} /></Suspense>}
  </span>;
}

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

/** Every card: time, then status, then identity, with the to-do button at the end of that line. */
export function NotificationCardHeader({ title, status, at, scope, identity, error, attributes }: {
  title: ReactNode; status: string; at?: string; scope?: ChatScope & NotificationPreview & { taskId?: string }; identity?: string; error?: string; attributes?: Record<string, string | number | undefined>;
}) {
  const queryIdentity = useTaskQueryIdentity(scope?.deviceId);
  const remoteNativeChat = isNativeRemoteSessionContext() && scope?.deviceId !== getNativeRemoteDeviceId();
  const canLoadChat = !remoteNativeChat || hasNativeNotificationDeviceActions();
  const chat = useQuery({
    queryKey: ['notification-header', queryIdentity.key, scope?.deviceId, scope?.employeeId, scope?.sessionId],
    enabled: Boolean(scope) && !(scope?.employeeName && scope.model && scope.effort && validTime(at)) && queryIdentity.ready && canLoadChat, staleTime: 60_000, retry: false,
    queryFn: async ({ signal }) => {
      const { deviceId, employeeId, sessionId } = scope!;
      const response = remoteNativeChat
        ? await requestNativeNotificationDeviceAction<Awaited<ReturnType<typeof runtimeAPI.instance.getChat>>>(
          { deviceId, signal },
          { operation: 'chatMetadata', employeeId, sessionId })
        : await runtimeAPI.instance.getChat(sessionId, employeeId,
          { includeMessages: false, includeToolExecutions: false }, deviceId,
          { signal, timeoutMs: 8_000, revalidateAuthorization: true });
      if (response.success === false || response.conversation?.id !== scope!.sessionId) throw new Error('Chat metadata unavailable.');
      return response.conversation;
    },
  });
  const context = chat.data?.sessionContext;
  const model = scope?.model ?? context?.providerSettings?.chatModel;
  const effort = scope?.effort ?? context?.reasoningEffortOverride ?? context?.providerSettings?.reasoningEffort;
  const effortLabel = effort === 'xhigh' ? 'Extra high' : effort && effort.charAt(0).toUpperCase() + effort.slice(1);
  const employee = scope?.employeeName?.trim() || chat.data?.agentName?.trim();
  const time = validTime(at) ?? validTime(chat.data?.lastActivity) ?? validTime(chat.data?.startTime);
  const employeeUnavailable = !identity && !employee && scope && canLoadChat && queryIdentity.ready &&
    (chat.isLoading ? 'Loading employee…' : '');
  const metadata = [status, identity || [employee, model, effortLabel].filter(Boolean).join(' · ')].filter(Boolean).join(' · ');
  const headerSlot = useContext(NotificationHeaderContext);
  const header = <header className="space-y-1" {...attributes}>
    <div className="min-w-0 truncate text-sm font-semibold">{title}</div>
    <div className={`${notificationCaptionClass} flex min-w-0 items-center gap-1.5`}>
      <NotificationTime at={time} loading={chat.isLoading} />
      <span aria-hidden="true">·</span>
      {/* The to-do button sits right after the status text, not at the far edge of the card. */}
      <HoverScrollTitle className="min-w-0 shrink" label={metadata} tapToScroll>{metadata}</HoverScrollTitle>
      {scope && <HeaderTodos scope={scope} />}
    </div>
    {employeeUnavailable && <p className={notificationCaptionClass}>{employeeUnavailable}</p>}
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
    {scope && <NotificationOriginalAsk scope={scope} />}
  </header>;
  return headerSlot ? createPortal(header, headerSlot) : header;
}
