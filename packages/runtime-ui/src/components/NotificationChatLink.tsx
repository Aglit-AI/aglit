import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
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
  const label = title ? [ticketId || task?.ticketLabel, title].filter(Boolean).join(' · ')
    : chat.data?.title?.trim() || 'Chat';
  return <NotificationChatTitleLink href={href} label={label} onOpen={onOpen} compact={compact} />;
}

export function NotificationChatTitleLink({ href, label, onOpen, compact }: {
  href: string; label: string; onOpen?: () => void; compact?: boolean;
}) {
  return <a href={href} data-managed-chat-link
    className={`group inline-flex min-w-0 max-w-full items-start gap-1 ${compact ? 'text-xs font-medium' : 'text-sm font-semibold'} leading-5 text-[var(--aglit-color-text)] hover:underline underline-offset-4 focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400`}
    onClick={event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      navigateEmployeeChatLink(href, event);
      onOpen?.();
    }}>
    <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]" title={label}>{label}</span>
    <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--aglit-color-secondary)] group-hover:text-[var(--aglit-color-text)]" aria-hidden="true" />
  </a>;
}
