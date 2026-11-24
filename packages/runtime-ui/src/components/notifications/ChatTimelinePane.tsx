import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { runtimeAPI } from '../../api/runtime-api';
import { TextChatTimeline } from '../chat/text/TextChatTimeline';

type Scope = { deviceId: string; employeeId: string; sessionId: string };

const noop = () => undefined;

/**
 * The chat's own timeline, for a quick audit above a Notifications card. It is
 * read only once the person scrolls up to it, so paging through cards stays fast.
 */
export function ChatTimelinePane({ scope, active, topInset, bottomInset, onUnavailable }: {
  scope: Scope;
  active: boolean;
  topInset: number;
  bottomInset: number;
  /** The chat could not be read (e.g. it no longer exists). */
  onUnavailable?: () => void;
}) {
  const chat = useQuery({
    queryKey: ['notification-chat-timeline', scope.deviceId, scope.employeeId, scope.sessionId],
    enabled: active, staleTime: 15_000, retry: false,
    queryFn: async ({ signal }) => {
      const response = await runtimeAPI.instance.getChat(scope.sessionId, scope.employeeId,
        { includeMessages: true, includeToolExecutions: true, messageLimit: 80 }, scope.deviceId,
        { signal, timeoutMs: 15_000, silentReconnect: true });
      const conversation = response.conversation;
      if (response.success === false || !conversation || conversation.id !== scope.sessionId) {
        throw new Error('The chat could not be loaded.');
      }
      return conversation;
    },
  });

  const failed = chat.isError;
  useEffect(() => { if (failed) onUnavailable?.(); }, [failed, onUnavailable]);

  // The chat page's own light theme, so messages read as they do there.
  return <div className="aglit-remote-chat-light-theme flex h-full min-h-0 flex-col bg-[var(--aglit-color-surface)]"
    style={{ paddingTop: topInset, paddingBottom: bottomInset }}>
    {chat.data ? <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-1 pt-1">
      <TextChatTimeline sessionId={scope.sessionId} employeeId={scope.employeeId} deviceId={scope.deviceId}
        sessionProp={chat.data} pendingToolApproval={null} approvingToolId={null}
        onReviewPendingApproval={noop} isDialogOpen compactSizing />
    </div> : <p role="status" className="m-auto px-4 text-center text-sm text-[var(--aglit-color-secondary)]">
      {chat.isError ? 'The chat could not be loaded.' : 'Loading chat…'}
    </p>}
  </div>;
}
