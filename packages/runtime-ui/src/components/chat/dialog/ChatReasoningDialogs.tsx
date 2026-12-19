import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { type ComponentProps, memo, useCallback } from 'react';

import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';

import AssistantReasoningDialog from '../AssistantReasoningDialog';
import { ToolDetailDialog } from '../ToolDetailDialog';

type TrackChatInteraction = (
  eventName: string,
  params?: Record<string, string | number | boolean | undefined>
) => void;

type ChatReasoningDialogsProps = {
  isAssistantReasoningOpen: boolean;
  assistantReasoningMessages: ComponentProps<typeof AssistantReasoningDialog>['messages'] | null;
  fallbackToolExecutions: ToolExecutionRecord[];
  formatTimestamp: (value: Date | string) => string;
  sessionId: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
  compact: boolean;
  scrollRef: ComponentProps<typeof AssistantReasoningDialog>['scrollRef'];
  pendingToolApproval: SessionPausedAction | null;
  approvingToolId: string | null;
  quotaNotice?: {
    label: string;
    onClick: () => void;
  };
  reasoningSelectedTool: ToolExecutionRecord | null;
  onCloseAssistantReasoning: () => void;
  onSelectReasoningTool: (tool: ToolExecutionRecord | null) => void;
  setActiveStreamId: (streamId: string | null) => void;
  trackChatInteraction: TrackChatInteraction;
};

export const ChatReasoningDialogs = memo(function ChatReasoningDialogs({
  isAssistantReasoningOpen,
  assistantReasoningMessages,
  fallbackToolExecutions,
  formatTimestamp,
  sessionId,
  employeeId,
  deviceId,
  compact,
  scrollRef,
  pendingToolApproval,
  approvingToolId,
  quotaNotice,
  reasoningSelectedTool,
  onCloseAssistantReasoning,
  onSelectReasoningTool,
  setActiveStreamId,
  trackChatInteraction,
}: ChatReasoningDialogsProps) {
  const handleReasoningStreamPreview = useCallback(
    (streamId: string) => {
      if (!streamId) {
        return;
      }
      trackChatInteraction('chat_live_stream_opened', {
        source: 'reasoning_preview',
        stream_id: streamId,
      });
      setActiveStreamId(streamId);
    },
    [setActiveStreamId, trackChatInteraction]
  );

  return (
    <>
      {isAssistantReasoningOpen && assistantReasoningMessages ? (
        <AssistantReasoningDialog
          isOpen={true}
          onClose={onCloseAssistantReasoning}
          messages={assistantReasoningMessages}
          fallbackToolExecutions={fallbackToolExecutions}
          formatTimestamp={formatTimestamp}
          sessionId={sessionId}
          resourceScopeForMessage={sourceId =>
            employeeId && sessionId && (!sourceId || sourceId === sessionId)
              ? { employeeId, sessionId, deviceId: deviceId ?? undefined }
              : undefined
          }
          onStreamPreviewClick={handleReasoningStreamPreview}
          onToolClick={tool => onSelectReasoningTool(tool)}
          compact={compact}
          scrollRef={scrollRef}
          pendingToolApproval={pendingToolApproval}
          approvingToolId={approvingToolId}
          quotaNotice={quotaNotice}
        />
      ) : null}
      {reasoningSelectedTool ? (
        <ToolDetailDialog
          execution={reasoningSelectedTool}
          employeeId={employeeId}
          deviceId={deviceId}
          onClose={() => onSelectReasoningTool(null)}
          sessionId={sessionId}
          resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
        />
      ) : null}
    </>
  );
});
