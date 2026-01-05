/**
 * TextChatContainer - Text Mode Chat View
 *
 * Simple wrapper around TextChatTimeline.
 *
 * Note: As of the controller hook refactoring, UI state (collapsed messages,
 * expanded tools, expanded args) is now managed by useTextChatTimelineController
 * inside TextChatTimeline, so this component has been simplified.
 *
 * TextChatTimeline now fetches data from stores using sessionId and agentId.
 */

import type { SessionConversation } from '@aglit-ai/types';

import { TextChatTimeline } from './TextChatTimeline';

interface TextChatContainerProps {
  /** Session ID for data fetching from stores */
  sessionId: string;
  /** Agent ID for data fetching from stores */
  agentId: string;
  /** Optional session override (for cases where session is managed by parent) */
  sessionProp?: SessionConversation | null;
  /** Format timestamp for display */
  formatTimestamp: (date: Date) => string;
  /** Whether to hide tool events in timeline */
  hideToolEvents?: boolean;
  /** Approve tool callback */
  onApproveTool?: (executionId: string, payload?: unknown) => Promise<void>;
  /** Reject tool callback */
  onRejectTool?: (executionId: string) => Promise<void>;
  /** Live stream preview open callback */
  onLiveStreamPreviewOpen?: (streamId: string, frameTimestamp?: number | null) => void;
  /** Toggle agent mode callback */
  onToggleAgentMode?: () => void;
  /** Streaming text from LLM */
  streamingText?: string;
  /** Show hidden messages for debugging */
  showHiddenMessages?: boolean;
  /** Counter for user message sent (triggers scroll) */
  userMessageSentCounter?: number;
  /** Example phrase selected callback */
  onExamplePhraseSelect?: (phrase: string) => void;
  /** Show example chips in empty state */
  showExampleChipsInEmptyState?: boolean;
  /** Tool dialog toggle callback */
  onToolDialogToggle?: (isOpen: boolean) => void;
  /** Example carousel variant */
  exampleCarouselVariant?: 'default' | 'compact';
  /** Whether parent dialog is open */
  isDialogOpen?: boolean;
  /** Open approval dialog callback */
  onOpenApprovalDialog?: () => void;
  /** Open assistant dialog callback */
  onAssistantDialogOpen?: () => void;
  /** Open todo dialog callback */
  onOpenTodoDialog?: () => void;
}

export function TextChatContainer({
  sessionId,
  agentId,
  sessionProp,
  formatTimestamp,
  hideToolEvents,
  onApproveTool,
  onRejectTool,
  onLiveStreamPreviewOpen,
  onToggleAgentMode,
  streamingText,
  showHiddenMessages,
  userMessageSentCounter,
  onExamplePhraseSelect,
  showExampleChipsInEmptyState,
  onToolDialogToggle,
  exampleCarouselVariant,
  isDialogOpen,
  onOpenApprovalDialog,
  onAssistantDialogOpen,
  onOpenTodoDialog,
}: TextChatContainerProps) {
  return (
    <TextChatTimeline
      // Primary identifiers - component fetches data from stores
      sessionId={sessionId}
      agentId={agentId}
      // Optional session override
      sessionProp={sessionProp}
      // Formatting utility
      formatTimestamp={formatTimestamp}
      // Timeline building config
      hideToolEvents={hideToolEvents}
      // Action callbacks
      onApproveTool={onApproveTool}
      onRejectTool={onRejectTool}
      onLiveStreamPreviewOpen={onLiveStreamPreviewOpen}
      onToggleAgentMode={onToggleAgentMode}
      // Optional UI props
      streamingText={streamingText}
      showHiddenMessages={showHiddenMessages}
      userMessageSentCounter={userMessageSentCounter}
      // Optional callbacks and dialog state
      onExamplePhraseSelect={onExamplePhraseSelect}
      showExampleChipsInEmptyState={showExampleChipsInEmptyState}
      onToolDialogToggle={onToolDialogToggle}
      exampleCarouselVariant={exampleCarouselVariant}
      isDialogOpen={isDialogOpen}
      onOpenApprovalDialog={onOpenApprovalDialog}
      onAssistantDialogOpen={onAssistantDialogOpen}
      onOpenTodoDialog={onOpenTodoDialog}
    />
  );
}
