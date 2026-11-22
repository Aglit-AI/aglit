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
  lazy,
  Suspense,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Check, ListChecks } from 'lucide-react';

import type { Provider, SessionTodoItem } from '@aglit-ai/types';
import { ChatComposerSendIcon } from './ChatComposerSendIcon';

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
import type { TodoListDialogProps } from './TodoListDialog';
const TodoListDialog = lazy(() => import('./TodoListDialog').then(module => ({ default: module.TodoListDialog })));
import {
  buildAttachmentFromFile,
  dataTransferHasFiles,
  formatFileSize,
  getFilesFromFileList,
  resolveAttachmentPreview,
} from './chatInputAttachmentUtils';
import { resolveChatInputPlaceholder } from './chatInputPlaceholder';
import { resolveChatInputPrimaryActionMode, shouldShowComposerVoiceAction } from './chatInputPrimaryAction';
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
  onEnqueueClick?: (messageOverride?: string) => void | Promise<void>;
  onQueuePendingMessage?: (messageOverride?: string) => void | Promise<void>;
  onOpenDialogRequest?: () => void | Promise<void>;
  queueDisabled?: boolean;
  queueing?: boolean;
  queuedMessages?: SessionTodoItem[];
  dialogProps?: Omit<TodoListDialogProps, 'isOpen' | 'onClose' | 'todos'>;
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
  suggestedFollowUps?: readonly string[];
  suggestedFollowUpsContainer?: HTMLDivElement | null;
  onSuggestedFollowUpsDisplayed?: () => void;
  awaitingSuggestedReply?: boolean;
  placeholder?: string;
  onMessageChange: (value: string) => void;
  onAbort?: () => void;
  onSendClick: (messageOverride?: string) => void;
  followUpDisabled: boolean;
  showEnqueueButtonOverride?: boolean;
  followUpHelperText?: string;
  layout?: 'default' | 'inline';
  voiceInputMode?: 'dictation' | 'voice';
  voiceAvailable?: boolean;
  voiceModeActiveOverride?: boolean;
  avatarModeActive?: boolean;
  onToggleAvatarMode?: () => void;
  isLoadingOverride?: boolean;
  attachment?: AttachmentProps;
  allowAppCapture?: boolean;
  allowCameraCapture?: boolean;
  allowAudioCapture?: boolean;
  allowVideoCapture?: boolean;
  allowSketchCapture?: boolean;
  todo?: TodoProps;
  quotaNotice?: QuotaNoticeProps;
  provider?: ProviderSelectorProps;
}
export const ChatInputPanel = memo(function ChatInputPanel({
  sessionId,
  attachmentStorageKey: suppliedAttachmentStorageKey,
  showUnsafeWarning,
  followUpMessage,
  suggestedFollowUps,
  suggestedFollowUpsContainer,
  onSuggestedFollowUpsDisplayed,
  awaitingSuggestedReply = false,
  placeholder,
  onMessageChange,
  onAbort,
  onSendClick,
  followUpDisabled,
  showEnqueueButtonOverride,
  followUpHelperText,
  layout,
  voiceModeActiveOverride,
  voiceAvailable = false,
  isLoadingOverride,
  attachment,
  allowAppCapture = true,
  allowCameraCapture = true,
  allowAudioCapture = true,
  allowVideoCapture = true,
  allowSketchCapture = true,
  todo,
  quotaNotice,
  provider,
}: ChatInputPanelProps) {
  const defaultAttachmentStorageKey = useAttachmentStorageKey(sessionId);
  const attachmentStorageKey = suppliedAttachmentStorageKey ?? defaultAttachmentStorageKey;
  const { t } = useTypedTranslation();
  useMobileChatViewport();
  const { error: showError } = useToast();
  const requestVoiceStart = useVoiceSessionStore(state => state.requestVoiceStart);
  const requestVoiceStop = useVoiceSessionStore(state => state.requestVoiceStop);
  const voiceState = useVoiceSession(sessionId);
  const recordingState = useMemo((): RecordingState => {
    const storeState = voiceState.recordingState;
    if (storeState === 'connecting') return 'connecting';
    if (storeState === 'recording') return 'recording';
    if (storeState === 'processing') return 'processing';
    return 'idle';
  }, [voiceState.recordingState]);
  const isVoiceMode = voiceModeActiveOverride ?? voiceState.isVoiceMode;
  const composerRef = useRef<HTMLDivElement>(null);
  const suggestionsRef = useRef<HTMLDivElement>(null);
  const [submissionVersion, setSubmissionVersion] = useState(0);
  const audioLevel = Math.max(voiceState.micAudioLevel, voiceState.isTTSPlaying ? voiceState.ttsAudioLevel : 0);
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
  const [queueDialogMounted, setQueueDialogMounted] = useState(false);
  useEffect(() => { if (queueDialogOpen) setQueueDialogMounted(true); }, [queueDialogOpen]);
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
  const showSuggestedFollowUps = (!isSending || awaitingSuggestedReply) && (!activeSessionHasRun || awaitingSuggestedReply) &&
    !hasAttachment && (awaitingSuggestedReply || Boolean(suggestedFollowUpsContainer)) && Boolean(suggestedFollowUps?.length);
  useEffect(() => {
    const row = suggestionsRef.current;
    if (!showSuggestedFollowUps || !row || !onSuggestedFollowUpsDisplayed) return;
    const isLaidOut = () => row.offsetWidth > 0 && row.offsetHeight > 0;
    if (isLaidOut()) {
      onSuggestedFollowUpsDisplayed();
      return;
    }
    const observer = new ResizeObserver(() => {
      if (!isLaidOut()) return;
      observer.disconnect();
      onSuggestedFollowUpsDisplayed();
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [showSuggestedFollowUps, suggestedFollowUpsContainer, onSuggestedFollowUpsDisplayed]);
  useEffect(() => {
    const row = suggestionsRef.current;
    if (!row) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1);
      const next = Math.max(0, Math.min(row.scrollWidth - row.clientWidth, row.scrollLeft + delta));
      if (next === row.scrollLeft) return;
      row.scrollLeft = next;
      event.preventDefault();
      event.stopPropagation();
    };
    row.addEventListener('wheel', onWheel, { passive: false });
    return () => row.removeEventListener('wheel', onWheel);
  }, [showSuggestedFollowUps, suggestedFollowUpsContainer]);
  const composerRunActive = Boolean(onAbort) || activeSessionHasRun || isStreaming;
  const shouldShowSpeakAction = !composerRunActive && shouldShowComposerVoiceAction({ voiceAvailable, hasTextDraft: hasContent, hasPendingAttachments: hasAttachment });
  // An existing call must stay cancellable even if the account catalog refreshes,
  // a model turn starts, or a draft changes while Voice is connecting.
  const keepVoiceAction = isVoiceActive && !composerRunActive && !hasContent && !hasAttachment;
  const primaryActionMode = resolveChatInputPrimaryActionMode({
    hasAbortAction: Boolean(onAbort),
    canEnqueueMessage: shouldShowEnqueueButton && composerRunActive,
    hasPendingAttachments: hasAttachment,
    showSpeakAction: shouldShowSpeakAction,
    keepVoiceAction,
  });
  const primaryActionDisabled = shouldShowSpeakAction ? false : followUpDisabled;
  const checklistTodos = todo?.queuedMessages ?? [];
  const resolvedTodos = checklistTodos.filter(
    item => item.status === 'completed' || item.status === 'cancelled',
  ).length;
  const todoProgress = checklistTodos.length ? resolvedTodos / checklistTodos.length : 0;
  const checklistComplete = todoProgress === 1;
  const completionSplashRef = useRef<SVGSVGElement>(null);
  const previousChecklistRef = useRef<{ sessionId: string; incomplete: boolean } | null>(null);
  const completionSplashPendingRef = useRef(false);
  const checklistIncomplete = checklistTodos.length > 0 && !checklistComplete;
  useEffect(() => {
    const previous = previousChecklistRef.current;
    previousChecklistRef.current = { sessionId, incomplete: checklistIncomplete };
    if (previous?.sessionId !== sessionId || !checklistComplete) {
      completionSplashPendingRef.current = false;
      return;
    }
    if (previous.incomplete) completionSplashPendingRef.current = true;
    if (queueDialogOpen || !completionSplashPendingRef.current) return;
    completionSplashPendingRef.current = false;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const splash = completionSplashRef.current?.animate(
      [
        { opacity: 0, transform: 'scale(0.64)' },
        { opacity: 1, transform: 'scale(0.95)', offset: 0.32 },
        { opacity: 0, transform: 'scale(1.18)' },
      ],
      { duration: 480, easing: 'ease-out' },
    );
    return () => splash?.cancel();
  }, [checklistComplete, checklistIncomplete, queueDialogOpen, sessionId]);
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
  const handleVoiceActionClick = useCallback(() => {
    analyticsService.trackEvent('chat_speak_button_clicked', {
      session_id: sessionId,
      is_voice_active: isVoiceActive ? 1 : 0,
    });
    if (isVoiceActive) requestVoiceStop(sessionId);
    else if (!voiceAvailable) showError('Voice is unavailable for the selected account. Choose a connected account with voice support in Settings.');
    else requestVoiceStart(sessionId);
  }, [isVoiceActive, requestVoiceStart, requestVoiceStop, sessionId, voiceAvailable, showError]);
  const handlePrimaryActionClick = useCallback(() => {
    const latestMessage = composerRef.current?.textContent ?? followUpMessage;
    // iOS can deliver the tap before React has acknowledged the latest input event.
    // Match keyboard submission so draft clearing compares against the text being sent.
    flushSync(() => {
      onMessageChange(latestMessage);
    });
    analyticsService.trackEvent('chat_send_button_clicked', {
      session_id: sessionId,
      message_length: followUpMessage.trim().length,
      has_attachment: pendingAttachment ? 1 : 0,
      attachment_count: attachmentCount,
    });
    setSubmissionVersion(version => version + 1);
    onSendClick(latestMessage);
  }, [
    attachmentCount,
    followUpMessage,
    onMessageChange,
    onSendClick,
    pendingAttachment,
    sessionId,
  ]);
  const voiceModeButton = (<VoiceWaveButton
              onClick={handleVoiceActionClick}
              disabled={false}
              recordingState={recordingState}
              audioLevel={audioLevel}
              size={isInlineLayout ? 34 : 32}
              isVoiceMode={isVoiceActive}
              captureConfirmed={recordingState === 'recording'}
              iconOnly
              label={
                recordingState === 'connecting'
                  ? 'Connecting voice · Cancel'
                  : recordingState === 'recording'
                  ? 'Microphone on · End voice session'
                  : isVoiceActive
                    ? 'Voice session active · End voice session'
                    : 'Start voice session'
              }
            />);
  const suggestionsRow = showSuggestedFollowUps ? (
    <div ref={suggestionsRef} className="-mx-1 overflow-x-auto overscroll-x-contain pb-1" aria-label="Suggested follow-ups" role="region" tabIndex={0}>
      <div className="flex w-max flex-nowrap items-center gap-2 px-1">
        {suggestedFollowUps?.map(suggestion => (
          <button
            key={suggestion}
            type="button"
            className="chat-follow-up-suggestion-chip shrink-0 whitespace-nowrap rounded-full border border-[color:color-mix(in_srgb,currentColor_45%,transparent)] px-3 py-1.5 text-xs font-medium transition-colors"
            onClick={() => onSendClick(suggestion)}
          >
            {suggestion}
          </button>
        ))}
      </div>
    </div>
  ) : null;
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
        {suggestionsRow && (suggestedFollowUpsContainer
          ? createPortal(suggestionsRow, suggestedFollowUpsContainer)
          : suggestionsRow)}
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
            {todo?.dialogProps && (
              <button
                type="button"
                aria-label={t('chat.viewChecklist')}
                aria-haspopup="dialog"
                title={t('chat.viewChecklist')}
                onClick={() => {
                  setQueueDialogOpen(true);
                  void todo.onOpenDialogRequest?.();
                }}
                className={`relative inline-flex ${actionButtonSizeClass} items-center justify-center rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 ${
                  checklistComplete
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'bg-white text-slate-900 hover:bg-emerald-50'
                }`}
              >
                {!checklistComplete && (
                  <svg viewBox="0 0 32 32" className="pointer-events-none absolute inset-0 h-full w-full -rotate-90" fill="none" aria-hidden="true">
                    <circle cx="16" cy="16" r="14.5" stroke="currentColor" strokeWidth="2.5" className="text-emerald-100" />
                    {todoProgress > 0 && (
                      <circle
                        cx="16" cy="16" r="14.5" pathLength="1"
                        stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
                        strokeDasharray={`${todoProgress} 1`}
                        className="text-emerald-500 transition-[stroke-dasharray] duration-300 motion-reduce:transition-none"
                      />
                    )}
                  </svg>
                )}
                {checklistComplete ? <Check size={actionIconSize + 2} aria-hidden="true" /> : <ListChecks size={actionIconSize + 2} aria-hidden="true" />}
                {checklistComplete && (
                  <svg
                    ref={completionSplashRef}
                    viewBox="0 0 32 32"
                    className="pointer-events-none absolute inset-0 h-full w-full overflow-visible text-emerald-500 opacity-0"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M16 -2v-4m0 40v4M-2 16h-4m40 0h4M3 3 0 0m29 3 3-3M3 29l-3 3m29-3 3 3" />
                    <path d="M9 -1h.01M33 9h.01M23 33h.01M-1 23h.01" strokeWidth="2.5" />
                  </svg>
                )}
              </button>
            )}
            {(isVoiceActive || shouldShowSpeakAction) && voiceModeButton}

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
                    <ChatComposerSendIcon size={actionIconSize} />
                  </button>
                ) : primaryActionMode !== 'speak' ? (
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
                    <ChatComposerSendIcon size={actionIconSize} />
                  </button>
                ) : null}
              </>
            )}
          </div>
        </div>
        {followUpHelperText ? <p className="text-xs text-slate-400">{followUpHelperText}</p> : null}
      </div>
      {/* Todo List Dialog */}
      {todo && (queueDialogOpen || queueDialogMounted) && (
        <Suspense fallback={null}><TodoListDialog
          isOpen={queueDialogOpen}
          onClose={handleCloseQueueDialog}
          todos={todo.queuedMessages}
          {...todo.dialogProps}
        /></Suspense>
      )}
    </div>
  );
});
