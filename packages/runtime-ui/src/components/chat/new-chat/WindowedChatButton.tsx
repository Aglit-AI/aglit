import { normalizeExamplePhraseList } from '@aglit-ai/types';
import { MessageSquare } from 'lucide-react';
import { useRef, useState } from 'react';
import { runtimeAPI } from '../../../api/runtime-api';
import { isFloatingChatViewport } from '../../../constants/responsiveLayout';
import { useToast } from '../../../hooks/useToast';
import { useAgentStore } from '../../../stores/agentStore';
import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { type MiniChatDescriptor, useWebChatDockStore } from '../../../stores/webChatDockStore';

const defaultChatExamples = [
  'What can you help me with?',
  'Help me plan my next steps.',
  'Help me think through a problem.',
];

/** Opens a new windowed chat for the employee and device; shared by the composer and stream toolbar. */
export function useOpenWindowedChat(employeeId?: string | null, deviceId?: string | null) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const { error: showError } = useToast();

  const openChatFor = async (employeeId?: string | null, deviceId?: string | null, name?: string,
    source?: MiniChatDescriptor
  ) => {
    const targetEmployeeId = employeeId?.trim();
    if (!targetEmployeeId || pending.current || !isFloatingChatViewport(window)) return;
    const accountScopeKey = useWebChatDockStore.getState().accountScopeKey;
    const returnView = useRemoteRouteStore.getState().view === 'tasks' ? 'tasks' : 'new-chat';
    pending.current = true;
    setBusy(true);
    try {
      const result = await runtimeAPI.initSession({
        employeeId: targetEmployeeId,
        deviceId: deviceId?.trim() || undefined,
        userInitiated: true,
        autoApproveTools: false,
        focus: false,
      });
      const sessionId = result.sessionId?.trim();
      if (!result.success || !sessionId) throw new Error(result.error || 'Could not open a chat.');
      const dock = useWebChatDockStore.getState();
      if (dock.accountScopeKey !== accountScopeKey) return;
      const ownerId = result.employeeId?.trim() || targetEmployeeId;
      const context = useRemoteScopeStore.getState().activeContext;
      const scopedContext = context?.deviceId === deviceId?.trim() && context?.resolvedEmployeeId === ownerId
        ? context
        : null;
      const agent = useAgentStore.getState().agents.find(candidate => candidate.id === ownerId);
      const configuredExamples = normalizeExamplePhraseList(scopedContext?.resolvedAgentExamplePhrases ?? agent?.examplePhrases);
      if (ownerId !== targetEmployeeId) throw new Error('Could not open the selected employee’s chat.');
      const next: MiniChatDescriptor = {
        sessionId,
        isNewWindow: true,
        openReason: 'explicit',
        employeeId: ownerId,
        deviceId,
        title: '',
        participants: [{ id: ownerId, name: name || scopedContext?.resolvedAgentName || agent?.name || 'Assistant' }],
        examplePhrases: configuredExamples.length > 0 ? configuredExamples : normalizeExamplePhraseList(defaultChatExamples),
        returnView,
      };
      // Check again after the request. The original may have been closed or used meanwhile.
      const original = source && dock.chats.find(chat => chat.sessionId === source.sessionId &&
        chat.employeeId === source.employeeId && chat.deviceId === source.deviceId);
      if (source && !original) return;
      if (original?.isNewWindow) dock.replaceChat(original, next);
      else dock.openChat(next, { highlight: true });
    } catch (error) {
      showError(error instanceof Error ? error.message : 'Could not open a chat.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return { openChat: () => openChatFor(employeeId, deviceId), openChatFor, busy };
}

export function WindowedChatButton({
  employeeId,
  deviceId,
  className = '',
}: {
  employeeId?: string | null;
  deviceId?: string | null;
  className?: string;
}) {
  const { openChat, busy } = useOpenWindowedChat(employeeId, deviceId);
  return (
    <button
      type="button"
      onClick={() => { void openChat(); }}
      disabled={busy || !employeeId?.trim()}
      aria-busy={busy}
      className={`${className} inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm transition hover:bg-neutral-50 disabled:opacity-60 sm:h-10`}
    >
      <MessageSquare className="h-4 w-4" aria-hidden="true" />
      Chat
    </button>
  );
}
