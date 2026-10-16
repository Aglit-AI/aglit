import { useTypedTranslation } from '@/i18n';

import {
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';

import type { Provider, SessionTodoItem } from '@aglit-ai/types';
import { ListChecks, Loader2, Send } from 'lucide-react';

import analyticsService from '../../../analytics';
import { useToast } from '../../../hooks/useToast';
import { normalizePendingAttachments, useAttachmentStorageKey, useAttachmentStore } from '../../../stores/attachmentStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { useVoiceSession, useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { ENABLE_QUEUE_BUTTON_DEBUG_LOGS } from '../../../utils/debugFlags';
import { PastedContentInput } from '../PastedContentInput';
import { SKETCH_APP_ID } from '../sketch/sketchConstants';
import { VoiceWaveButton } from '../voice/VoiceWaveButton';
import { AttachmentPill } from './AttachmentPill';
import { type AttachmentProps, ChatAttachmentControls } from './ChatAttachmentControls';
import { ProviderSelectorChips, type ProviderSelectorOption } from './ProviderSelectorChips';
import { TodoListDialog, type TodoListDialogProps } from './TodoListDialog';
import {
  buildAttachmentFromFile,
  dataTransferHasFiles,
  formatFileSize,
  getFilesFromFileList,
  resolveAttachmentPreview,
} from './chatInputAttachmentUtils';
import { resolveChatInputPlaceholder } from './chatInputPlaceholder';
import { resolveChatInputPrimaryActionMode } from './chatInputPrimaryAction';
import { useMobileChatViewport } from './useMobileChatViewport';
import { useMobileVoiceComposerFocus } from './useMobileVoiceComposerFocus';

type MobileChatLaunchIntentPayload = {
  type?: unknown;
  sessionId?: unknown;
  createdAt?: unknown;
};

export type { AttachmentProps } from './ChatAttachmentControls';
export type RecordingState =
  | 'idle'
  | 'starting'
  | 'connecting'
  | 'recording'
  | 'processing'
  | 'error';
export interface TodoProps {
  onQueueClick?: (messageOverride?: string) => void | Promise<void>;
  onEnqueueClick?: (messageOverride?: string) => void | Promise<void>;
  onQueuePendingMessage?: (messageOverride?: string) => void | Promise<void>;
  onOpenDialogRequest?: () => void | Promise<void>;
  queueDisabled?: boolean;
  queueing?: boolean;
  queuedMessages?: SessionTodoItem[];
  queuedPendingCount?: number;
  dialogProps?: Omit<TodoListDialogProps, 'isOpen' | 'onClose' | 'todos'>;
}
export interface SuggestionProps {
  suggestedFollowUps?: readonly string[] | null;
  followUpSuggestions?: readonly string[] | null;
  prewarmSuggestions?: readonly string[] | null;
  learnedSuggestions?: readonly string[] | null;
  examplePhrases?: readonly string[] | null;
  awaitingUserMessage?: boolean;
  onSuggestionClick?: (value: string) => void;
}
export interface QuotaNoticeProps {
  label: string;
  onClick: () => void;
}
export interface ProviderSelectorProps {
  providerOptions: ProviderSelectorOption[];
  currentProvider?: Provider;
  onProviderChange?: (provider: Provider) => void;
}

export interface ChatInputPanelProps {
  sessionId: string;
  attachmentStorageKey?: string;
  showUnsafeWarning: boolean;
  followUpMessage: string;
  placeholder?: string;
  onMessageChange: (value: string) => void;
  onAbort?: () => void;
  onSendClick: (messageOverride?: string) => void;
  followUpDisabled: boolean;
  showEnqueueButtonOverride?: boolean;
  followUpHelperText?: string;
  layout?: 'default' | 'inline';
  voiceInputMode?: 'dictation' | 'voice';
  voiceModeActiveOverride?: boolean;
  isLoadingOverride?: boolean;
  attachment?: AttachmentProps;
  allowAppCapture?: boolean;
  allowCameraCapture?: boolean;
  allowAudioCapture?: boolean;
  allowVideoCapture?: boolean;
  allowSketchCapture?: boolean;
  todo?: TodoProps;
  suggestions?: SuggestionProps;
  quotaNotice?: QuotaNoticeProps;
  provider?: ProviderSelectorProps;
}
export const ChatInputPanel = memo(function ChatInputPanel({
  sessionId,
  attachmentStorageKey: suppliedAttachmentStorageKey,
  showUnsafeWarning,
  followUpMessage,
  placeholder,
  onMessageChange,
  onAbort,
  onSendClick,
  followUpDisabled,
  showEnqueueButtonOverride,
  followUpHelperText,
  layout,
  voiceModeActiveOverride,
  isLoadingOverride,
  attachment,
  allowAppCapture = true,
  allowCameraCapture = true,
  allowAudioCapture = true,
  allowVideoCapture = true,
  allowSketchCapture = true,
  todo,
  suggestions,
  quotaNotice,
  provider,
}: ChatInputPanelProps) {
  const defaultAttachmentStorageKey = useAttachmentStorageKey(sessionId);
  const attachmentStorageKey = suppliedAttachmentStorageKey ?? defaultAttachmentStorageKey;
  const MAX_FOLLOW_UP_SUGGESTIONS = 6;
  const sanitizeSuggestionList = (input: readonly string[] | null | undefined): string[] => {
    if (!Array.isArray(input)) {
      return [];
    }
    const seen = new Set<string>();
    const normalized: string[] = [];
    input.forEach(entry => {
      if (typeof entry !== 'string') {
        return;
      }
      const trimmed = entry.trim();
      if (!trimmed) {
        return;
      }
      const key = trimmed.toLowerCase();
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      normalized.push(trimmed);
    });
    return normalized.slice(0, MAX_FOLLOW_UP_SUGGESTIONS);
  };

  const { t } = useTypedTranslation();
  useMobileChatViewport();
  const { error: showError } = useToast();
  const requestVoiceStart = useVoiceSessionStore(state => state.requestVoiceStart);
  const requestVoiceStop = useVoiceSessionStore(state => state.requestVoiceStop);
  const clearSuggestion = useVoiceSessionStore(state => state.clearSuggestion);
  const voiceState = useVoiceSession(sessionId);
  const pendingSuggestion = useVoiceSessionStore(
    state => state.sessions[sessionId]?.pendingSuggestion ?? null
  );
  const recordingState = useMemo((): RecordingState => {
    const storeState = voiceState.recordingState;
    if (storeState === 'recording') return 'recording';
    if (storeState === 'processing') return 'processing';
    return 'idle';
  }, [voiceState.recordingState]);
  const isVoiceMode = voiceModeActiveOverride ?? voiceState.isVoiceMode;
  const composerRef = useRef<HTMLDivElement>(null);
  const [submissionVersion, setSubmissionVersion] = useState(0);
  const audioLevel = voiceState.micAudioLevel;
  const isVoiceActive = isVoiceMode || recordingState !== 'idle';
  useMobileVoiceComposerFocus(composerRef, isVoiceActive);
  const activeSessionEntry = useSessionStreamingStore(state => state.activeSessions[sessionId]);
  // Hydration/loading alone is not an executing task. The parent's onAbort handles
  // the immediate pending-send interval before authoritative run state arrives.
  const activeSessionHasRun = useSessionStreamingStore(
    state => state.getActivityState(sessionId).isRunActive
  );
  const pendingAttachments = useAttachmentStore(state =>
    normalizePendingAttachments(state.attachments[attachmentStorageKey])
  );
  const pendingAttachment = pendingAttachments[0] ?? null;
  const addPendingAttachments = useAttachmentStore(state => state.addPendingAttachments);
  const removePendingAttachment = useAttachmentStore(state => state.removePendingAttachment);
  const clearPendingAttachment = useAttachmentStore(state => state.clearPendingAttachment);
  const isStreaming = useMemo(() => {
    if (isLoadingOverride !== undefined) return isLoadingOverride;
    if (!activeSessionHasRun) return false;
    return Boolean(activeSessionEntry?.isStreaming || activeSessionEntry?.hasPendingApproval);
  }, [
    activeSessionHasRun,
    isLoadingOverride,
    activeSessionEntry?.isStreaming,
    activeSessionEntry?.hasPendingApproval,
  ]);
  const isSending = isStreaming;
  // This panel belongs to existing chats, including empty/task chats. The
  // explicit new-chat page owns example rotation in NewChatComposer.
  const resolvedPlaceholder = useMemo(
    () =>
      resolveChatInputPlaceholder({
        explicitPlaceholder: placeholder,
      }),
    [placeholder]
  );
  const [queueDialogOpen, setQueueDialogOpen] = useState(false);
  const lastHandledTodoDialogRequestRef = useRef<{ sessionId: string; nonce: number } | null>(null);
  const lastHandledVoiceIntentRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const maybeStartVoice = (payload: MobileChatLaunchIntentPayload | null | undefined) => {
      if (!payload || payload.type !== 'voice_record' || payload.sessionId !== sessionId) {
        return;
      }
      const createdAt = typeof payload.createdAt === 'number' ? payload.createdAt : Date.now();
      if (Date.now() - createdAt > 120_000) {
        return;
      }
      const intentKey = `${sessionId}:voice_record:${createdAt}`;
      if (lastHandledVoiceIntentRef.current === intentKey) {
        return;
      }
      lastHandledVoiceIntentRef.current = intentKey;
      requestAnimationFrame(() => {
        requestVoiceStart(sessionId);
      });
      try {
        delete (window as any).__AGLIT_MOBILE_CHAT_LAUNCH_INTENT__;
      } catch {
        (window as any).__AGLIT_MOBILE_CHAT_LAUNCH_INTENT__ = null;
      }
    };

    maybeStartVoice((window as any).__AGLIT_MOBILE_CHAT_LAUNCH_INTENT__);

    const handleLaunchIntent = (event: Event) => {
      maybeStartVoice((event as CustomEvent<MobileChatLaunchIntentPayload>).detail);
    };
    window.addEventListener('aglitMobileChatLaunchIntent', handleLaunchIntent);
    return () => {
      window.removeEventListener('aglitMobileChatLaunchIntent', handleLaunchIntent);
    };
  }, [requestVoiceStart, sessionId]);
  const textTimelineTodoDialogOpenRequestNonce = useVoiceSessionStore(
    state => state.sessions[sessionId]?.textTimelineTodoDialogOpenRequestNonce ?? 0
  );
  const lastInputLagTrackedAtRef = useRef<number>(0);
  const handleInputLatencySample = useCallback(
    ({ latencyMs, textLength }: { latencyMs: number; textLength: number }) => {
      if (!Number.isFinite(latencyMs) || latencyMs < 120) {
        return;
      }
      const now = Date.now();
      if (now - lastInputLagTrackedAtRef.current < 15_000) {
        return;
      }
      lastInputLagTrackedAtRef.current = now;
      analyticsService.trackEvent('chat_input_lag_detected', {
        session_id: sessionId,
        latency_ms: Math.round(latencyMs),
        text_length: textLength,
        is_streaming: isStreaming ? 1 : 0,
      });
    },
    [isStreaming, sessionId]
  );
  const trimmedMessage = followUpMessage.trim();
  const visibleFollowUpSuggestions = useMemo(() => {
    const directSuggestions = sanitizeSuggestionList(
      suggestions?.suggestedFollowUps ?? suggestions?.followUpSuggestions
    );
    if (directSuggestions.length > 0) {
      return directSuggestions;
    }
    if (!suggestions?.awaitingUserMessage) {
      return [];
    }
    const prewarmSuggestions = sanitizeSuggestionList(suggestions?.prewarmSuggestions);
    if (prewarmSuggestions.length > 0) {
      return prewarmSuggestions;
    }
    const learnedSuggestions = sanitizeSuggestionList(suggestions?.learnedSuggestions);
    if (learnedSuggestions.length > 0) {
      return learnedSuggestions;
    }
    return [];
  }, [
    suggestions?.awaitingUserMessage,
    suggestions?.followUpSuggestions,
    suggestions?.learnedSuggestions,
    suggestions?.prewarmSuggestions,
  ]);
  const hasSuggestedFollowUps = visibleFollowUpSuggestions.length > 0;
  const canQueueCurrentMessage =
    !todo?.queueing &&
    todo?.queueDisabled !== true &&
    trimmedMessage.length > 0 &&
    pendingAttachments.length === 0;
  const enqueuePendingMessage = todo?.onQueuePendingMessage ?? todo?.onEnqueueClick;
  useEffect(() => {
    const lastHandled = lastHandledTodoDialogRequestRef.current;
    if (!lastHandled || lastHandled.sessionId !== sessionId) {
      lastHandledTodoDialogRequestRef.current = {
        sessionId,
        nonce: textTimelineTodoDialogOpenRequestNonce,
      };
      return;
    }
    if (textTimelineTodoDialogOpenRequestNonce <= lastHandled.nonce) {
      return;
    }
    lastHandledTodoDialogRequestRef.current = {
      sessionId,
      nonce: textTimelineTodoDialogOpenRequestNonce,
    };
    analyticsService.trackEvent('chat_queue_dialog_opened', {
      session_id: sessionId,
      source: 'voice_request',
    });
    setQueueDialogOpen(true);
    void todo?.onOpenDialogRequest?.();
  }, [sessionId, textTimelineTodoDialogOpenRequestNonce, todo]);
  useEffect(() => {
    if (!sessionId || !pendingSuggestion) {
      return;
    }
    clearSuggestion(sessionId);
    suggestions?.onSuggestionClick?.(pendingSuggestion);
  }, [clearSuggestion, pendingSuggestion, sessionId, suggestions]);
  const handleQueueButton = useCallback(() => {
    const latestMessage = composerRef.current?.textContent ?? followUpMessage;
    if (canQueueCurrentMessage && todo?.onEnqueueClick) {
      analyticsService.trackEvent('chat_queue_button_clicked', {
        session_id: sessionId,
        action: 'enqueue_message',
        message_length: trimmedMessage.length,
      });
      todo.onEnqueueClick(latestMessage);
    } else {
      analyticsService.trackEvent('chat_queue_button_clicked', {
        session_id: sessionId,
        action: 'open_checklist',
      });
      analyticsService.trackEvent('chat_queue_dialog_opened', {
        session_id: sessionId,
        source: 'queue_button',
      });
      setQueueDialogOpen(true);
    }
  }, [canQueueCurrentMessage, followUpMessage, sessionId, todo, trimmedMessage.length]);
  const shouldShowEnqueueButton = Boolean(
    enqueuePendingMessage &&
    trimmedMessage.length > 0 &&
    ((showEnqueueButtonOverride ?? true) || isVoiceMode)
  );
  useEffect(() => {
    if (!ENABLE_QUEUE_BUTTON_DEBUG_LOGS) {
      return;
    }
    if (!isVoiceMode && trimmedMessage.length === 0) {
      return;
    }
    console.log(
      `[QueueButtonDebug][ChatInputPanel] visibility ${JSON.stringify({
        sessionId,
        isVoiceMode,
        trimmedMessageLength: trimmedMessage.length,
        queueing: Boolean(todo?.queueing),
        queueDisabled: todo?.queueDisabled ?? null,
        showEnqueueButtonOverride: showEnqueueButtonOverride ?? null,
        hasEnqueueHandler: Boolean(enqueuePendingMessage),
        canQueueCurrentMessage,
        shouldShowEnqueueButton,
      })}`
    );
  }, [
    canQueueCurrentMessage,
    enqueuePendingMessage,
    isVoiceMode,
    sessionId,
    shouldShowEnqueueButton,
    showEnqueueButtonOverride,
    todo?.queueDisabled,
    todo?.queueing,
    trimmedMessage.length,
  ]);
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (!followUpDisabled) {
          const latestMessage = event.currentTarget.textContent ?? followUpMessage;
          flushSync(() => {
            onMessageChange(latestMessage);
          });
          analyticsService.trackEvent('chat_send_key_submit', {
            session_id: sessionId,
            key: 'enter',
            message_length: latestMessage.trim().length,
          });
          setSubmissionVersion(version => version + 1);
          onSendClick(latestMessage);
        }
      }
    },
    [followUpDisabled, followUpMessage, onMessageChange, onSendClick, sessionId]
  );
  const handleCloseQueueDialog = useCallback(() => {
    analyticsService.trackEvent('chat_queue_dialog_closed', {
      session_id: sessionId,
    });
    setQueueDialogOpen(false);
  }, [sessionId]);
  const isInlineLayout = layout === 'inline';
  // A sub-16px editable field makes iPhone Safari zoom and clip the action buttons.
  const textareaBaseClasses =
    'chat-input-textarea-theme min-w-0 flex-1 rounded-xl border text-base sm:text-sm leading-5 resize-none transition-colors pointer-events-auto focus:outline-none';
  const hasContent = followUpMessage.trim().length > 0;
  const textareaSizeClasses = hasContent
    ? isInlineLayout
      ? 'min-h-[2.5rem] max-h-[7rem] px-3 py-2 overflow-y-auto'
      : 'min-h-9 max-h-[6rem] px-3 py-2 overflow-y-auto'
    : isInlineLayout
      ? 'min-h-10 px-3 py-2 overflow-y-auto'
      : 'min-h-9 px-3 py-2 overflow-y-auto';
  const hasAttachment = pendingAttachments.length > 0;
  const keepVoiceAction = isVoiceActive && !hasContent && !hasAttachment;
  const shouldShowSpeakAction =
    keepVoiceAction || (!hasContent && !hasAttachment && !onAbort && !activeSessionHasRun);
  const primaryActionMode = resolveChatInputPrimaryActionMode({
    hasAbortAction: Boolean(onAbort),
    canEnqueueMessage: shouldShowEnqueueButton,
    hasPendingAttachments: hasAttachment,
    showSpeakAction: shouldShowSpeakAction,
    keepVoiceAction,
  });
  const primaryActionDisabled = shouldShowSpeakAction ? false : followUpDisabled;
  const actionButtonSizeClass = isInlineLayout
    ? 'h-[34px] w-[34px] min-h-[34px] min-w-[34px] shrink-0 overflow-visible'
    : 'h-8 w-8 min-h-8 min-w-8 shrink-0 overflow-visible';
  const actionIconSize = isInlineLayout ? 14 : 13;
  const attachedInputs = useMemo(() => {
    return pendingAttachments.map(pendingAttachment => {
      const rawName =
        typeof pendingAttachment.name === 'string' && pendingAttachment.name.trim().length > 0
          ? pendingAttachment.name.trim()
          : null;
      const name = rawName ?? pendingAttachment.file?.name ?? 'attachment';
      const size = pendingAttachment.size;
      const sizeLabel =
        typeof size === 'number' && Number.isFinite(size) && size > 0 ? formatFileSize(size) : null;
      const preview = resolveAttachmentPreview(pendingAttachment);
      return {
        name,
        sizeLabel,
        icon: preview.src,
        showPreviewIcon: preview.isImagePreview,
        subtitle: pendingAttachment.windowName ?? pendingAttachment.appName ?? null,
      };
    });
  }, [pendingAttachments]);
  const attachmentCount = pendingAttachments.length;

  const handleDroppedFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) {
        return false;
      }
      const attachments = [];
      let failedCount = 0;
      for (const file of files) {
        const result = buildAttachmentFromFile(file);
        if ('error' in result) {
          failedCount += 1;
          continue;
        }
        attachments.push(result.attachment);
      }
      if (attachments.length === 0) {
        analyticsService.trackEvent('chat_attachment_failed', {
          session_id: sessionId,
          source: 'chat_input_drop',
        });
        showError(failedCount > 1 ? 'Could not attach those files.' : 'Attachment error');
        clearPendingAttachment(attachmentStorageKey);
        return true;
      }
      addPendingAttachments(attachmentStorageKey, attachments);
      analyticsService.trackEvent('chat_attachment_selected', {
        session_id: sessionId,
        source: 'chat_input_drop',
        attachment_count: attachments.length,
        attachment_type: attachments.some(attachment => attachment.mimeType.startsWith('image/'))
          ? 'image'
          : 'file',
      });
      return true;
    },
    [addPendingAttachments, clearPendingAttachment, attachmentStorageKey, showError]
  );
  const handleComposerDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!dataTransferHasFiles(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, []);
  const handleComposerDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!dataTransferHasFiles(event.dataTransfer)) {
        return;
      }
      const files = getFilesFromFileList(event.dataTransfer.files);
      if (files.length === 0) {
        return;
      }
      event.preventDefault();
      void handleDroppedFiles(files);
    },
    [handleDroppedFiles]
  );
  const handleAttachmentRemove = useCallback(
    (index = 0) => {
      analyticsService.trackEvent('chat_attachment_removed', {
        session_id: sessionId,
      });
      if (attachment?.onAttachmentRemove) {
        attachment.onAttachmentRemove();
        return;
      }
      removePendingAttachment(attachmentStorageKey, index);
    },
    [attachment, removePendingAttachment, sessionId, attachmentStorageKey]
  );
  const sketchStreamId = useMemo(() => {
    if (!pendingAttachment) {
      return null;
    }
    const normalizedAppId =
      typeof pendingAttachment.appId === 'string'
        ? pendingAttachment.appId.trim().toLowerCase()
        : '';
    if (normalizedAppId !== SKETCH_APP_ID) {
      return null;
    }
    const normalizedWindowId =
      typeof pendingAttachment.windowId === 'string' ? pendingAttachment.windowId.trim() : '';
    return normalizedWindowId.length > 0 ? normalizedWindowId : null;
  }, [pendingAttachment]);
  const handleAttachmentChipClick = useCallback(() => {
    if (!sketchStreamId) {
      return;
    }
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return;
    }
    analyticsService.trackEvent('chat_attachment_preview_opened', {
      session_id: normalizedSessionId,
      attachment_type: 'sketch',
      stream_id: sketchStreamId,
    });
    window.dispatchEvent(
      new CustomEvent(`aglit-session-event-${normalizedSessionId}`, {
        detail: { type: 'live_stream_expand', streamId: sketchStreamId },
      })
    );
  }, [sessionId, sketchStreamId]);
  const handlePrimaryActionClick = useCallback(() => {
    if (shouldShowSpeakAction) {
      analyticsService.trackEvent('chat_speak_button_clicked', {
        session_id: sessionId,
        is_voice_active: isVoiceActive ? 1 : 0,
      });
      if (isVoiceActive) {
        requestVoiceStop(sessionId);
      } else {
        requestVoiceStart(sessionId);
      }
      return;
    }
    analyticsService.trackEvent('chat_send_button_clicked', {
      session_id: sessionId,
      message_length: followUpMessage.trim().length,
      has_attachment: pendingAttachment ? 1 : 0,
      attachment_count: attachmentCount,
    });
    setSubmissionVersion(version => version + 1);
    onSendClick(composerRef.current?.textContent ?? followUpMessage);
  }, [
    attachmentCount,
    followUpMessage,
    isVoiceActive,
    onSendClick,
    pendingAttachment,
    requestVoiceStart,
    requestVoiceStop,
    sessionId,
    shouldShowSpeakAction,
  ]);
  const renderSuggestionChips = () => {
    if (!hasSuggestedFollowUps || !suggestions?.onSuggestionClick) return null;
    return (
      <div className="flex flex-col gap-2">
        <div className="-mx-1 flex overflow-x-auto pb-1">
          <div className="flex flex-nowrap items-center gap-2 px-1">
            {visibleFollowUpSuggestions.map((suggestion, index) => (
              <button
                key={`${suggestion}-${index}`}
                type="button"
                onClick={() => {
                  analyticsService.trackEvent('chat_suggestion_chip_clicked', {
                    session_id: sessionId,
                    suggestion_index: index,
                    suggestion_length: suggestion.trim().length,
                  });
                  suggestions.onSuggestionClick!(suggestion);
                }}
                className="chat-follow-up-suggestion-chip shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
              >
                {`"${suggestion}"`}
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  };
  return (
    <div
      className={`flex-shrink-0 ${isInlineLayout ? 'space-y-2 pb-2' : 'space-y-4'}`}
      onDragOver={handleComposerDragOver}
      onDrop={handleComposerDrop}
    >
      {/* Provider selector */}
      {provider?.onProviderChange && provider.currentProvider && (
        <ProviderSelectorChips
          label={t('chat.provider')}
          options={provider.providerOptions}
          value={provider.currentProvider}
          disabled={isSending || isStreaming}
          onChange={nextProvider => {
            analyticsService.trackEvent('chat_provider_chip_clicked', {
              session_id: sessionId,
              provider: nextProvider,
            });
            provider.onProviderChange!(nextProvider);
          }}
        />
      )}
      <div className={isInlineLayout ? 'space-y-2' : 'space-y-2'}>
        {quotaNotice && (
          <button
            type="button"
            onClick={() => {
              analyticsService.trackEvent('chat_quota_notice_clicked', {
                session_id: sessionId,
              });
              quotaNotice.onClick();
            }}
            className="w-full rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-left text-xs font-medium text-amber-100 transition hover:border-amber-400/60 hover:bg-amber-500/20"
          >
            {quotaNotice.label}
          </button>
        )}
        {renderSuggestionChips()}
        {hasAttachment ? (
          <div className="-mx-1 flex overflow-x-auto pb-2">
            <div className="flex flex-nowrap items-center gap-2 px-1">
              {attachedInputs.map((input, index) => (
                <AttachmentPill
                  key={`${input.name}-${index}`}
                  name={input.name}
                  title={input.subtitle ? `${input.name} - ${input.subtitle}` : input.name}
                  iconSrc={input.icon}
                  showPreviewIcon={input.showPreviewIcon}
                  onClick={index === 0 && sketchStreamId ? handleAttachmentChipClick : undefined}
                  onRemove={() => handleAttachmentRemove(index)}
                  removeLabel={t('chat.removeAttachment')}
                />
              ))}
            </div>
          </div>
        ) : null}
        {showUnsafeWarning && (
          <div className="px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg">
            <p className="text-xs text-amber-200/90">
              {t('chat.confirmDataWarning', {
                provider:
                  provider?.currentProvider === 'claude'
                    ? 'Anthropic'
                    : provider?.currentProvider === 'gemini'
                      ? 'Google'
                      : 'OpenAI',
              })}
            </p>
          </div>
        )}
        {/* Messenger-style input bar */}
        <div
          className={`chat-input-mobile-friendly flex ${hasContent ? 'items-end' : 'items-center'} ${isInlineLayout ? 'gap-1' : 'gap-2'}`}
        >
          {/* Left buttons */}
          <div className="chat-input-mobile-actions flex flex-col items-start gap-1">
            <ChatAttachmentControls
              sessionId={sessionId}
              attachmentStorageKey={attachmentStorageKey}
              isInlineLayout={isInlineLayout}
              isSending={isSending}
              isStreaming={isStreaming}
              // Existing chats accept attachment follow-ups during a response.
              allowWhileStreaming
              attachmentOverride={attachment as AttachmentProps | undefined}
              allowAppCapture={allowAppCapture}
              allowCameraCapture={allowCameraCapture}
              allowAudioCapture={allowAudioCapture}
              allowVideoCapture={allowVideoCapture}
              allowSketchCapture={allowSketchCapture}
              showAttachmentSummary={false}
            />
          </div>
          {/* Input */}
          <div className="chat-input-mobile-field flex-1">
            <PastedContentInput
              inputRef={composerRef}
              value={followUpMessage}
              submissionVersion={submissionVersion}
              onChange={onMessageChange}
              onInputLatencySample={handleInputLatencySample}
              onPasteFiles={handleDroppedFiles}
              onDropFiles={handleDroppedFiles}
              onKeyDown={handleKeyDown}
              placeholder={resolvedPlaceholder}
              className={`${textareaBaseClasses} ${textareaSizeClasses}`}
            />
          </div>
          {/* Right buttons */}
          <div className="chat-input-mobile-actions flex items-center gap-1">
            {/* Todo list button (always visible) */}
            {todo?.onQueueClick && (
              <button
                onClick={handleQueueButton}
                disabled={todo.queueing}
                className={`relative inline-flex ${actionButtonSizeClass} items-center justify-center rounded-full border transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
                  (todo.queuedPendingCount ?? 0) > 0
                    ? 'aglit-accent-icon-button aglit-accent-icon-button-active animate-pulse'
                    : 'chat-dialog-action-theme'
                }`}
                style={{ color: '#ffffff' }}
                type="button"
                aria-label={t('chat.viewChecklist')}
                title={t('chat.viewChecklist')}
              >
                {todo.queueing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ListChecks size={actionIconSize} />
                )}
                {(todo.queuedPendingCount ?? 0) > 0 ? (
                  <span className="aglit-count-badge absolute -right-1 -top-1 inline-flex min-h-[16px] min-w-[16px] items-center justify-center rounded-full bg-white px-0.5 text-[10px] font-semibold leading-none text-neutral-950 ring-2 ring-neutral-950/15">
                    {todo.queuedPendingCount}
                  </span>
                ) : null}
              </button>
            )}
            {/* Stop button or Send button */}
            {primaryActionMode === 'stop' ? (
              <button
                onClick={() => {
                  analyticsService.trackEvent('chat_stop_button_clicked', {
                    session_id: sessionId,
                  });
                  onAbort?.();
                }}
                className={`inline-flex ${actionButtonSizeClass} items-center justify-center rounded-full bg-gradient-to-r from-red-600 via-rose-500 to-orange-400 text-white shadow-[0_0_20px_rgba(248,113,113,0.35)] hover:shadow-[0_0_35px_rgba(248,113,113,0.55)] transition-all`}
                type="button"
                aria-label={t('chat.terminateRequest')}
              >
                <span
                  className={`${isInlineLayout ? 'h-[11px] w-[11px]' : 'h-2.5 w-2.5'} rounded-sm bg-white`}
                />
              </button>
            ) : (
              <>
                {primaryActionMode === 'enqueue' ? (
                  <button
                    onClick={() => {
                      analyticsService.trackEvent('chat_enqueue_button_clicked', {
                        session_id: sessionId,
                        message_length: trimmedMessage.length,
                      });
                      void enqueuePendingMessage?.(
                        composerRef.current?.textContent ?? followUpMessage
                      );
                    }}
                    disabled={todo?.queueDisabled}
                    className={`aglit-accent-primary-button inline-flex ${actionButtonSizeClass} items-center justify-center rounded-full transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-60`}
                    type="button"
                    aria-label={t('chat.sendFollowUp')}
                    title={t('chat.addMessageToQueue')}
                  >
                    <Send className="shrink-0" size={actionIconSize} />
                  </button>
                ) : primaryActionMode === 'speak' ? (
                  <VoiceWaveButton
                    onClick={handlePrimaryActionClick}
                    disabled={false}
                    recordingState={recordingState}
                    audioLevel={audioLevel}
                    size={isInlineLayout ? 34 : 32}
                    isVoiceMode={isVoiceActive}
                    captureConfirmed={recordingState === 'recording'}
                    iconOnly
                    label={
                      recordingState === 'recording'
                        ? 'Microphone on · End voice session'
                        : isVoiceActive
                          ? 'Voice session active · End voice session'
                          : 'Start voice session'
                    }
                  />
                ) : (
                  <button
                    onClick={handlePrimaryActionClick}
                    disabled={primaryActionDisabled}
                    className={`aglit-accent-primary-button inline-flex ${actionButtonSizeClass} items-center justify-center rounded-full transition-all duration-200 ${
                      primaryActionDisabled
                        ? 'cursor-not-allowed'
                        : 'ring-2 ring-offset-2 ring-offset-[var(--aglit-theme-app-bg,#020617)] animate-pulse-glow'
                    }`}
                    style={
                      primaryActionDisabled
                        ? undefined
                        : ({
                            boxShadow:
                              '0 0 28px rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.55), 0 0 52px -18px rgb(var(--aglit-theme-secondary-rgb, 59 130 246) / 0.7)',
                            borderColor: 'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.44)',
                            ['--tw-ring-color' as any]:
                              'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.6)',
                          } as CSSProperties)
                    }
                    type="button"
                    aria-label={t('chat.sendFollowUp')}
                  >
                    <Send className="shrink-0" size={actionIconSize} />
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {followUpHelperText ? <p className="text-xs text-slate-400">{followUpHelperText}</p> : null}
      </div>
      {/* Todo List Dialog */}
      {todo && (
        <TodoListDialog
          isOpen={queueDialogOpen}
          onClose={handleCloseQueueDialog}
          todos={todo.queuedMessages}
          {...todo.dialogProps}
        />
      )}
    </div>
  );
});
