import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { runtimeAPI } from '../api/runtime-api';
import { usePersistedTaskMetadata } from '../hooks/usePersistedTaskTitle';
import { useTaskQueryIdentity } from '../hooks/useTaskQueryIdentity';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';
import { navigateEmployeeChatLink } from './employeeChatLinkNavigation';

/** The same original-chat title and navigation in attention items and updates. */
export function NotificationChatLink({ deviceId, employeeId, sessionId, href, taskId, ticketId, taskName, onOpen, compact }: {
  deviceId: string; employeeId: string; sessionId: string; href: string;
  taskId?: string; ticketId?: string; taskName?: string; onOpen?: () => void; compact?: boolean;
}) {
  const identity = useTaskQueryIdentity(deviceId);
  const chat = useQuery({
    queryKey: ['notification-chat-title', identity.key, deviceId, employeeId, sessionId],
    enabled: identity.ready && !(ticketId && taskName),
    staleTime: 30_000, retry: false,
    queryFn: async ({ signal }) => {
      const response = await runtimeAPI.instance.getChat(sessionId, employeeId,
        { includeMessages: false, includeToolExecutions: true, toolExecutionLimit: 1 }, deviceId,
        { revalidateAuthorization: true, signal, timeoutMs: 8_000 });
      const conversation = response.conversation;
      if (response.success === false || !conversation || conversation.id !== sessionId ||
          conversation.employeeId !== employeeId) throw new Error('Chat title unavailable.');
      return conversation;
    },
  });
  const linkedTaskId = taskId || resolveSessionTaskId(chat.data);
  const { data: task } = usePersistedTaskMetadata({ taskId: linkedTaskId, sessionId, employeeId, deviceId,
    enabled: Boolean(linkedTaskId) && !(ticketId && taskName) });
  const title = taskName?.trim() || task?.title?.trim();
  const name = title || chat.data?.title?.trim() || 'Chat';
  const shortName = name.split(/\r?\n/, 1)[0].trim();
  const headerName = shortName.length > 80 ? `${shortName.slice(0, 79).trimEnd()}…` : shortName;
  const label = [ticketId || task?.ticketLabel, headerName].filter(Boolean).join(' · ');
  return <NotificationChatTitleLink href={href} label={label} onOpen={onOpen} compact={compact} />;
}

export function NotificationChatTitleLink({ href, label, onOpen, compact }: {
  href: string; label: string; onOpen?: () => void; compact?: boolean;
}) {
  // Compact is a card's title row: the whole row opens the chat, like a list row, with a
  // hover and pressed background and a trailing chevron.
  return <a href={href} data-managed-chat-link
    className={`group min-w-0 max-w-full gap-1 leading-5 text-[var(--aglit-color-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400 ${compact
      ? '-mx-2 flex w-[calc(100%+1rem)] items-center rounded-lg px-2 py-1 text-sm font-semibold transition-colors hover:bg-neutral-500/10 active:bg-neutral-500/15'
      : 'inline-flex items-start text-sm font-semibold underline-offset-4 hover:underline focus-visible:rounded'}`}
    onClick={event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      navigateEmployeeChatLink(href, event);
      onOpen?.();
    }}>
    <span className={compact ? 'min-w-0 flex-1 truncate' : 'min-w-0 whitespace-normal [overflow-wrap:anywhere]'} title={label}>{label}</span>
    <ChevronRight className={`h-4 w-4 shrink-0 text-[var(--aglit-color-secondary)] transition-transform group-hover:text-[var(--aglit-color-text)] ${compact ? 'group-hover:translate-x-0.5' : 'mt-0.5'}`} aria-hidden="true" />
  </a>;
}
