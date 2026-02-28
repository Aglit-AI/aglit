/**
 * ChatInputPanel Component
 *
 * Unified chat input panel with voice, attachments, suggestions, and todo management.
 *
 * This component uses sessionId-based store reads for:
 * - Voice state (recordingState, audioLevel) from voiceSessionStore
 * - Attachment summary from attachmentStore
 * - Streaming state from sessionStreamingStore
 *
 * Essential callbacks that require parent context are still passed as props.
 */
import { useTypedTranslation } from '@/i18n';

import { type KeyboardEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Provider, SessionTodoItem } from '@aglit-ai/types';
import { ListChecks, Loader2, Paperclip, Plus, Send, X } from 'lucide-react';

import analyticsService from '../../../analytics';
import { useAttachmentStore } from '../../../stores/attachmentStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { useVoiceSession, useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { ENABLE_QUEUE_BUTTON_DEBUG_LOGS } from '../../../utils/debugFlags';
import { PastedContentInput } from '../PastedContentInput';
import { SKETCH_APP_ID } from '../sketch/sketchConstants';
import { VoiceWaveButton } from '../voice/VoiceWaveButton';
import { type AttachmentProps, ChatAttachmentControls } from './ChatAttachmentControls';
import { ProviderSelectorChips, type ProviderSelectorOption } from './ProviderSelectorChips';
import { TodoListDialog, type TodoListDialogProps } from './TodoListDialog';
import { formatFileSize } from './chatInputAttachmentUtils';

export type { AttachmentProps } from './ChatAttachmentControls';

export type RecordingState =
  | 'idle'
  | 'starting'
  | 'connecting'
  | 'recording'
  | 'processing'
  | 'error';

/** Todo/queue related props */
export interface TodoProps {
  /** Callback when queue button is clicked */
  onQueueClick?: () => void | Promise<void>;
  /** Callback when user clicks the + button to enqueue current message */
  onEnqueueClick?: () => void | Promise<void>;
  /** Callback when user clicks send during active session to queue pending message */
  onQueuePendingMessage?: () => void | Promise<void>;
  /** Whether queueing is disabled */
  queueDisabled?: boolean;
  /** Whether a queueing operation is in progress */
  queueing?: boolean;
  /** Queued todo items */
  queuedMessages?: SessionTodoItem[];
  /** Number of pending items in the queue */
  queuedPendingCount?: number;
  /** External trigger to force open the todo dialog (increment to trigger) */
  queueDialogSignal?: number;
  /** Props for the TodoListDialog (proof, execution, stream viewing) */
  dialogProps?: Omit<TodoListDialogProps, 'isOpen' | 'onClose' | 'todos'>;
}

/** Suggestion chip props */
export interface SuggestionProps {
  /** Suggested follow-up messages */
  suggestedFollowUps?: string[];
  /** Callback when a suggestion is clicked */
  onSuggestionClick?: (value: string) => void;
}

export interface QuotaNoticeProps {
  label: string;
  onClick: () => void;
}

/** Provider selection props (optional) */
export interface ProviderSelectorProps {
  /** Available provider options */
  providerOptions: ProviderSelectorOption[];
  /** Currently selected provider */
  currentProvider?: Provider;
  /** Callback when provider is changed */
  onProviderChange?: (provider: Provider) => void;
}

// ============================================================================
// Main Component
// ============================================================================

export interface ChatInputPanelProps {
  // Session identification - primary props for store lookups
  /** Session ID for store lookups (voice state, attachments, streaming) */
  sessionId: string;

  // Core message props (kept flat for simplicity)
  /** Whether to show the data sharing warning */
  showUnsafeWarning: boolean;
  /** Current message text */
  followUpMessage: string;
  /** Input placeholder text */
  placeholder: string;
  /** Callback when message text changes */
  onMessageChange: (value: string) => void;
  /** Callback to abort the current request */
  onAbort?: () => void;
  /** Callback when send button is clicked */
  onSendClick: () => void;
  /** Whether the send button is disabled */
  followUpDisabled: boolean;
  /** Override visibility for the pending-message (+) button */
  showEnqueueButtonOverride?: boolean;
  /** Helper text shown below the input */
  followUpHelperText?: string;
  /** Layout mode */
  layout?: 'default' | 'inline';
  /** Behavior for mic click when not in voice mode */
  voiceInputMode?: 'dictation' | 'voice';
  /** Optional explicit voice-mode UI state from parent (used when session IDs are transitioning) */
  voiceModeActiveOverride?: boolean;
  /**
   * Override for isSending/isStreaming state. When provided, uses this instead of
   * reading from sessionStreamingStore. Useful for local loading states (hydration).
   */
  isLoadingOverride?: boolean;
  // Grouped props
  /** Attachment props (optional, defaults to built-in attachment controller) */
  attachment?: AttachmentProps;
  /** When false, hides the app capture option from the attachment menu. */
  allowAppCapture?: boolean;
  /** When false, hides the camera capture option from the attachment menu. */
  allowCameraCapture?: boolean;
  /** When false, hides the audio capture option from the attachment menu. */
  allowAudioCapture?: boolean;
  /** When false, hides the video capture option from the attachment menu. */
  allowVideoCapture?: boolean;
  /** When false, hides the sketch option from the attachment menu. */
  allowSketchCapture?: boolean;
  /** Todo/queue props (optional) */
  todo?: TodoProps;
  /** Suggestion props (optional) */
  suggestions?: SuggestionProps;
  /** Provider quota notice (optional) */
  quotaNotice?: QuotaNoticeProps;
  /** Provider selector props (optional) */
  provider?: ProviderSelectorProps;
}

export const ChatInputPanel = memo(function ChatInputPanel({
  sessionId,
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
  voiceInputMode = 'dictation',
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
  const { t } = useTypedTranslation();
  const requestVoiceStart = useVoiceSessionStore(state => state.requestVoiceStart);
  const requestVoiceStop = useVoiceSessionStore(state => state.requestVoiceStop);
  const requestDictationStart = useVoiceSessionStore(state => state.requestDictationStart);
  const requestDictationStop = useVoiceSessionStore(state => state.requestDictationStop);

  // ============================================================================
  // Store-based state reads
  // ============================================================================

  // Voice state from voiceSessionStore (keyed by sessionId)
  const voiceState = useVoiceSession(sessionId);
  const recordingState = useMemo((): RecordingState => {
    // Map voice store recording state to component RecordingState type
    const storeState = voiceState.recordingState;
    if (storeState === 'recording') return 'recording';
    if (storeState === 'processing') return 'processing';
    return 'idle';
  }, [voiceState.recordingState]);
  const audioLevel = voiceState.micAudioLevel;
  const isVoiceMode = voiceModeActiveOverride ?? voiceState.isVoiceMode;
  const isDictating = voiceState.isDictating;
  const isVoiceActive = isVoiceMode || (recordingState !== 'idle' && !isDictating);

  // Session streaming state from sessionStreamingStore
  const activeSessionEntry = useSessionStreamingStore(state => state.activeSessions[sessionId]);
  const pendingAttachment = useAttachmentStore(state => state.attachments[sessionId] ?? null);
  const clearPendingAttachment = useAttachmentStore(state => state.clearPendingAttachment);

  const isStreaming = useMemo(() => {
    // Use override if provided (for local loading states like hydration)
    if (isLoadingOverride !== undefined) return isLoadingOverride;
    return Boolean(
      activeSessionEntry?.status === 'active' ||
      activeSessionEntry?.isStreaming ||
      activeSessionEntry?.hasPendingApproval
    );
  }, [
    isLoadingOverride,
    activeSessionEntry?.status,
    activeSessionEntry?.isStreaming,
    activeSessionEntry?.hasPendingApproval,
  ]);

  // isSending is effectively the same as isStreaming for UI purposes
  const isSending = isStreaming;

  // ============================================================================
  // Component state
  // ============================================================================

  const [queueDialogOpen, setQueueDialogOpen] = useState(false);
  const externalQueueSignalRef = useRef<number | null>(null);
  const lastInputLagTrackedAtRef = useRef<number>(0);
  const handleInputLatencySample = useCallback(
    ({ latencyMs, textLength }: { latencyMs: number; textLength: number }) => {
      // Track rare high-latency typing samples to investigate input freezes.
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

  const handleMicrophoneClick = useCallback(() => {
    console.log('[ChatInputPanel] microphone click', {
      sessionId,
      isVoiceMode: isVoiceActive,
      isDictating,
      voiceInputMode,
      recordingState,
    });
    // If in voice mode, stop voice mode
    if (isVoiceActive) {
      analyticsService.trackEvent('chat_mic_clicked', {
        session_id: sessionId,
        action: 'stop_voice_mode',
      });
      requestVoiceStop(sessionId);
      return;
    }
    // If currently dictating in text mode, stop dictation
    if (isDictating) {
      analyticsService.trackEvent('chat_mic_clicked', {
        session_id: sessionId,
        action: 'stop_dictation',
      });
      requestDictationStop(sessionId);
      return;
    }
    if (voiceInputMode === 'voice') {
      analyticsService.trackEvent('chat_mic_clicked', {
        session_id: sessionId,
        action: 'start_voice_mode',
      });
      requestVoiceStart(sessionId);
      return;
    }
    // Start dictation in text mode (transcription appends to input field)
    analyticsService.trackEvent('chat_mic_clicked', {
      session_id: sessionId,
      action: 'start_dictation',
    });
    requestDictationStart(sessionId);
  }, [
    isVoiceActive,
    isDictating,
    voiceInputMode,
    requestVoiceStart,
    requestVoiceStop,
    requestDictationStart,
    requestDictationStop,
    sessionId,
  ]);

  const trimmedMessage = followUpMessage.trim();
  const hasSuggestedFollowUps = Boolean(suggestions?.suggestedFollowUps?.length);
  const canQueueCurrentMessage =
    !todo?.queueing && todo?.queueDisabled !== true && trimmedMessage.length > 0;
  const enqueuePendingMessage = todo?.onQueuePendingMessage ?? todo?.onEnqueueClick;

  // Handle external queue dialog signal
  useEffect(() => {
    if (typeof todo?.queueDialogSignal !== 'number') return;
    if (externalQueueSignalRef.current === null) {
      externalQueueSignalRef.current = todo.queueDialogSignal;
      return;
    }
    if (todo.queueDialogSignal !== externalQueueSignalRef.current) {
      externalQueueSignalRef.current = todo.queueDialogSignal;
      analyticsService.trackEvent('chat_queue_dialog_opened', {
        session_id: sessionId,
        source: 'external_signal',
      });
      setQueueDialogOpen(true);
    }
  }, [todo?.queueDialogSignal, sessionId]);

  const handleQueueButton = useCallback(() => {
    // If there's a message, send/enqueue it (backend decides based on session state)
    // Otherwise, open the todo dialog to view queued items
    if (canQueueCurrentMessage && todo?.onEnqueueClick) {
      analyticsService.trackEvent('chat_queue_button_clicked', {
        session_id: sessionId,
        action: 'enqueue_message',
        message_length: trimmedMessage.length,
      });
      todo.onEnqueueClick();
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
  }, [canQueueCurrentMessage, sessionId, todo, trimmedMessage.length]);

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
          analyticsService.trackEvent('chat_send_key_submit', {
            session_id: sessionId,
            key: 'enter',
            message_length: followUpMessage.trim().length,
          });
          onSendClick();
        }
      }
    },
    [followUpDisabled, followUpMessage, onSendClick, sessionId]
  );

  const handleCloseQueueDialog = useCallback(() => {
    analyticsService.trackEvent('chat_queue_dialog_closed', {
      session_id: sessionId,
    });
    setQueueDialogOpen(false);
  }, [sessionId]);

  const isInlineLayout = layout === 'inline';
  const textareaBaseClasses =
    'flex-1 bg-slate-700/40 border border-slate-500/50 rounded-xl text-sm text-slate-50 placeholder-slate-200/80 focus:outline-none focus:border-sky-400/70 focus:ring-2 focus:ring-sky-500/30 resize-none shadow-inner transition-colors pointer-events-auto';
  const hasContent = followUpMessage.trim().length > 0;
  const textareaSizeClasses = hasContent
    ? isInlineLayout
      ? 'min-h-[2.5rem] max-h-[7rem] px-3 py-2 overflow-y-auto'
      : 'min-h-[2rem] max-h-[6rem] px-3 py-1.5 overflow-y-auto'
    : isInlineLayout
      ? 'h-10 px-3 py-2 overflow-hidden'
      : 'h-8 px-3 py-1.5 overflow-hidden';
  const hasAttachment = Boolean(pendingAttachment);
  const actionButtonSizeClass = isInlineLayout ? 'h-9 w-9' : 'h-8 w-8';
  const actionIconSize = isInlineLayout ? 15 : 14;

  const attachedInput = useMemo(() => {
    if (!pendingAttachment) {
      return null;
    }

    const rawName =
      typeof pendingAttachment.name === 'string' && pendingAttachment.name.trim().length > 0
        ? pendingAttachment.name.trim()
        : null;
    const name = rawName ?? pendingAttachment.file?.name ?? 'attachment';
    const size = pendingAttachment.size;
    const sizeLabel =
      typeof size === 'number' && Number.isFinite(size) && size > 0 ? formatFileSize(size) : null;

    return {
      name,
      sizeLabel,
      icon: pendingAttachment.appIcon ?? null,
      subtitle: pendingAttachment.windowName ?? pendingAttachment.appName ?? null,
    };
  }, [pendingAttachment]);

  const handleAttachmentRemove = useCallback(() => {
    analyticsService.trackEvent('chat_attachment_removed', {
      session_id: sessionId,
    });
    if (attachment?.onAttachmentRemove) {
      attachment.onAttachmentRemove();
      return;
    }
    clearPendingAttachment(sessionId);
  }, [attachment, clearPendingAttachment, sessionId]);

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

  const handleAttachmentChipKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (!sketchStreamId) {
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        handleAttachmentChipClick();
      }
    },
    [handleAttachmentChipClick, sketchStreamId]
  );

  const renderSuggestionChips = () => {
    if (!hasSuggestedFollowUps || !suggestions?.onSuggestionClick) return null;

    return (
      <div className="flex flex-col gap-2">
        <div className="-mx-1 flex overflow-x-auto pb-1">
          <div className="flex flex-nowrap items-center gap-2 px-1">
            {suggestions.suggestedFollowUps!.map((suggestion, index) => (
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
                className="shrink-0 rounded-full border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-100 transition-colors hover:border-sky-400/70 hover:bg-sky-500/20"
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
    <div className={`flex-shrink-0 ${isInlineLayout ? 'space-y-2 pb-2' : 'space-y-4'}`}>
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
        {hasAttachment && attachedInput ? (
          <div className="-mx-1 flex overflow-x-auto pb-1">
            <div className="flex flex-nowrap items-center gap-2 px-1">
              <div
                className={`inline-flex max-w-full shrink-0 items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] leading-none font-medium text-sky-100 ${
                  sketchStreamId ? 'cursor-pointer hover:bg-sky-500/20' : ''
                }`}
                title={
                  attachedInput.subtitle
                    ? `${attachedInput.name} - ${attachedInput.subtitle}`
                    : attachedInput.name
                }
                role={sketchStreamId ? 'button' : undefined}
                tabIndex={sketchStreamId ? 0 : undefined}
                onClick={sketchStreamId ? handleAttachmentChipClick : undefined}
                onKeyDown={sketchStreamId ? handleAttachmentChipKeyDown : undefined}
              >
                {attachedInput.icon ? (
                  <img
                    src={attachedInput.icon}
                    alt=""
                    className="h-3 w-3 flex-shrink-0 rounded object-contain"
                  />
                ) : (
                  <Paperclip size={10} className="flex-shrink-0 text-sky-200" />
                )}
                <span className="max-w-[10rem] truncate">{attachedInput.name}</span>
                <button
                  onClick={event => {
                    event.stopPropagation();
                    handleAttachmentRemove();
                  }}
                  type="button"
                  className="rounded-full p-0.5 text-sky-200/80 transition-colors hover:bg-sky-500/20 hover:text-white"
                  aria-label={t('chat.removeAttachment')}
                  title={t('chat.removeAttachment')}
                >
                  <X size={9} />
                </button>
              </div>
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
        <div className={`flex items-end ${isInlineLayout ? 'gap-1' : 'gap-2'}`}>
          {/* Left buttons */}
          <ChatAttachmentControls
            sessionId={sessionId}
            isInlineLayout={isInlineLayout}
            isSending={isSending}
            isStreaming={isStreaming}
            attachmentOverride={attachment as AttachmentProps | undefined}
            allowAppCapture={allowAppCapture}
            allowCameraCapture={allowCameraCapture}
            allowAudioCapture={allowAudioCapture}
            allowVideoCapture={allowVideoCapture}
            allowSketchCapture={allowSketchCapture}
            showAttachmentSummary={false}
            renderTrailing={
              <VoiceWaveButton
                onClick={handleMicrophoneClick}
                disabled={false}
                recordingState={recordingState}
                audioLevel={audioLevel}
                size={isInlineLayout ? 36 : 32}
                isVoiceMode={isVoiceActive}
              />
            }
          />

          {/* Input */}
          <PastedContentInput
            value={followUpMessage}
            onChange={onMessageChange}
            onInputLatencySample={handleInputLatencySample}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className={`${textareaBaseClasses} ${textareaSizeClasses}`}
          />

          {/* Right buttons */}
          <div className="flex items-center gap-1">
            {/* + button to enqueue message during active session */}
            {shouldShowEnqueueButton && (
              <button
                onClick={() => {
                  analyticsService.trackEvent('chat_enqueue_button_clicked', {
                    session_id: sessionId,
                    message_length: trimmedMessage.length,
                  });
                  void enqueuePendingMessage?.();
                }}
                disabled={todo?.queueDisabled}
                className={`inline-flex ${actionButtonSizeClass} items-center justify-center rounded-full border border-sky-400/60 bg-sky-500/20 text-sky-300 transition-all hover:bg-sky-500/30 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-60`}
                type="button"
                aria-label={t('chat.addToQueue')}
                title={t('chat.addMessageToQueue')}
              >
                <Plus size={actionIconSize} />
              </button>
            )}

            {/* Todo list button (always visible) */}
            {todo?.onQueueClick && (
              <button
                onClick={handleQueueButton}
                disabled={todo.queueing}
                className={`relative inline-flex ${actionButtonSizeClass} items-center justify-center rounded-full border transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
                  (todo.queuedPendingCount ?? 0) > 0
                    ? 'border-sky-400/60 bg-sky-500/20 text-sky-300 animate-pulse shadow-[0_0_20px_rgba(56,189,248,0.4)]'
                    : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:bg-slate-700/80 hover:text-white'
                }`}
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
                  <span className="absolute -right-1 -top-1 inline-flex min-h-[16px] min-w-[16px] items-center justify-center rounded-full bg-sky-400 px-0.5 text-[10px] font-semibold text-slate-900 shadow-[0_0_8px_rgba(56,189,248,0.45)]">
                    {todo.queuedPendingCount}
                  </span>
                ) : null}
              </button>
            )}

            {/* Stop button or Send button */}
            {onAbort ? (
              <button
                onClick={() => {
                  analyticsService.trackEvent('chat_stop_button_clicked', {
                    session_id: sessionId,
                  });
                  onAbort();
                }}
                className={`inline-flex ${actionButtonSizeClass} items-center justify-center rounded-full bg-gradient-to-r from-red-600 via-rose-500 to-orange-400 text-white shadow-[0_0_20px_rgba(248,113,113,0.35)] hover:shadow-[0_0_35px_rgba(248,113,113,0.55)] transition-all`}
                type="button"
                aria-label={t('chat.terminateRequest')}
              >
                <span
                  className={`${isInlineLayout ? 'h-3 w-3' : 'h-2.5 w-2.5'} rounded-sm bg-white`}
                />
              </button>
            ) : (
              <button
                onClick={() => {
                  analyticsService.trackEvent('chat_send_button_clicked', {
                    session_id: sessionId,
                    message_length: followUpMessage.trim().length,
                    has_attachment: pendingAttachment ? 1 : 0,
                  });
                  onSendClick();
                }}
                disabled={followUpDisabled}
                className={`inline-flex ${actionButtonSizeClass} items-center justify-center rounded-full bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 text-white transition-all duration-200 ${
                  followUpDisabled
                    ? 'cursor-not-allowed shadow-[0_0_14px_rgba(59,130,246,0.35)]'
                    : 'shadow-[0_0_28px_rgba(59,130,246,0.55)] hover:shadow-[0_0_45px_rgba(59,130,246,0.8)] ring-2 ring-offset-2 ring-offset-slate-950 ring-sky-300/60 animate-pulse-glow'
                }`}
                type="button"
                aria-label={t('chat.sendFollowUp')}
              >
                <Send size={actionIconSize} />
              </button>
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
