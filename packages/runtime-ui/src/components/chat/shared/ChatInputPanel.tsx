import { useTypedTranslation } from '@/i18n';

import {
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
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

import type { Provider, SessionTodoItem } from '@aglit-ai/types';
import { ChatComposerSendIcon } from './ChatComposerSendIcon';
import { HorizontalScrollbar } from '../../shared/HorizontalScrollbar';

import analyticsService from '../../../analytics';
import { useToast } from '../../../hooks/useToast';
import { normalizePendingAttachments, useAttachmentStorageKey, useAttachmentStore } from '../../../stores/attachmentStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { useVoiceSession, useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { ENABLE_QUEUE_BUTTON_DEBUG_LOGS } from '../../../utils/debugFlags';
import { PastedContentInput } from '../PastedContentInput';
import { SKETCH_APP_ID } from '../sketch/sketchConstants';
import { VoiceWaveButton } from '../voice/VoiceWaveButton';
import { AttachmentPill } from './AttachmentPill';
import { type AttachmentProps, ChatAttachmentControls } from './ChatAttachmentControls';
import { ChatModelPicker, type ChatModelPickerProps } from './ChatModelPicker';
import { ProviderSelectorChips, type ProviderSelectorOption } from './ProviderSelectorChips';
import type { TodoListDialogProps } from './TodoListDialog';
import { TodoChecklistButton } from './TodoChecklistButton';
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
import { notifyChatSendFailure, subscribeChatSendFailure } from './chatSendFailure';
import { useMobileChatViewport } from './useMobileChatViewport';
import { useMobileVoiceComposerFocus } from './useMobileVoiceComposerFocus';
import { ResponsiveOverlaySurface } from '../../ResponsiveOverlay';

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
  taskId?: string;
  humanCompletedAt?: string;
  completionPending?: boolean;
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
  inputRef?: React.RefObject<HTMLDivElement | null>;
  showUnsafeWarning: boolean;
  followUpMessage: string;
  suggestedFollowUps?: readonly string[];
  suggestedFollowUpAction?: ReactNode;
  suggestedFollowUpsContainer?: HTMLDivElement | null;
  onSuggestedFollowUpsDisplayed?: () => void;
  /** Keeps timeline suggestions visible while a run waits for this reply. */
  awaitingSuggestedReply?: boolean;
  placeholder?: string;
  onMessageChange: (value: string) => void;
  onAbort?: () => void;
  onSendClick: (messageOverride?: string) => void;
  followUpDisabled: boolean;
  showEnqueueButtonOverride?: boolean;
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
  modelPicker?: ChatModelPickerProps;
  taskReassignment?: ReactNode;
  quotaNotice?: QuotaNoticeProps;
  provider?: ProviderSelectorProps;
}
export const ChatInputPanel = memo(function ChatInputPanel({
  sessionId,
  attachmentStorageKey: suppliedAttachmentStorageKey,
  inputRef,
  showUnsafeWarning,
  followUpMessage,
  suggestedFollowUps,
  suggestedFollowUpAction,
  suggestedFollowUpsContainer,
  onSuggestedFollowUpsDisplayed,
  awaitingSuggestedReply = false,
  placeholder,
  onMessageChange,
  onAbort,
  onSendClick,
  followUpDisabled,
  showEnqueueButtonOverride,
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
  modelPicker,
  taskReassignment,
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
  const defaultInputRef = useRef<HTMLDivElement>(null);
  const composerRef = inputRef ?? defaultInputRef;
  const suggestionsRef = useRef<HTMLDivElement>(null);
  const [submissionVersion, setSubmissionVersion] = useState(0);
  // "Not sent" line below the input. A submitted draft either leaves the input because the
  // send path took it, or it stays (or comes back) with the reason shown here.
  const [notSent, setNotSent] = useState<{ reason: string; text: string } | null>(null);
  const submittedDraftRef = useRef<{ text: string; taken: boolean; at: number } | null>(null);
  const submitCheckTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const draftRef = useRef(followUpMessage);
  draftRef.current = followUpMessage;
  const submitDraftRef = useRef<(source: 'enter_key' | 'send_button', latestMessage: string) => void>(() => {});
  const audioLevel = Math.max(voiceState.micAudioLevel, voiceState.isTTSPlaying ? voiceState.ttsAudioLevel : 0);
  const isVoiceActive = isVoiceMode || recordingState !== 'idle';
  useMobileVoiceComposerFocus(composerRef, isVoiceActive);
  const activeSessionEntry = useSessionStreamingStore(state => state.activeSessions[sessionId]);
  // Hydration/loading alone is not an executing task. The parent's onAbort handles
  // the immediate pending-send interval before authoritative run state arrives.
  const activeSessionHasRun = useSessionStreamingStore(
    state => state.getActivityState(sessionId).isRunActive
  );
  // A turn that has started but shown nothing says why, so the chat never looks dead.
  const startupStatusText = activeSessionHasRun ? activeSessionEntry?.startupStatus?.text : undefined;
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
  const [quickActionsSession, setQuickActionsSession] = useState<string>();
  const quickActionsOpen = quickActionsSession === sessionId && !queueDialogOpen && Boolean(todo?.dialogProps?.quickActions);
  const openChecklist = () => {
    setQuickActionsSession(undefined);
    setQueueDialogOpen(true);
    void todo?.onOpenDialogRequest?.();
  };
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
        submitDraftRef.current('enter_key', event.currentTarget.textContent ?? followUpMessage);
      }
    },
    [followUpMessage]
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
    !hasAttachment && Boolean(suggestedFollowUpsContainer) && Boolean(suggestedFollowUps?.length);
  const showSuggestionsRow = Boolean(suggestedFollowUpsContainer) && (showSuggestedFollowUps || Boolean(suggestedFollowUpAction));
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
  }, [showSuggestionsRow, suggestedFollowUpsContainer]);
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
  const isSendingRef = useRef(isSending);
  isSendingRef.current = isSending;
  const failSend = useCallback((reason: string, text: string, alreadyLogged = false) => {
    clearTimeout(submitCheckTimerRef.current);
    submittedDraftRef.current = null;
    setNotSent({ reason, text: text.trim() });
    if (alreadyLogged) return;
    // The dock and the expanded pane both mark their chat with its device and employee.
    let identity: unknown[] = [];
    try {
      identity = JSON.parse(composerRef.current?.closest<HTMLElement>('[data-chat-identity]')?.dataset.chatIdentity ?? '[]');
    } catch { /* Ids are optional in the log line. */ }
    const conversation = useSessionConversationStore.getState().getConversation(sessionId);
    notifyChatSendFailure({
      sessionId,
      deviceId: typeof identity[0] === 'string' ? identity[0] : conversation?.sessionContext?.deviceId ?? null,
      employeeId: typeof identity[1] === 'string' ? identity[1]
        : conversation?.employeeId ?? useSessionStreamingStore.getState().activeSessions[sessionId]?.employeeId ?? null,
    }, reason);
  }, [sessionId]);
  // Enter and the send button both submit through here, so they cannot disagree about
  // whether a follow-up is sent now or queued behind the running turn.
  const queueFollowUp = primaryActionMode === 'enqueue' && Boolean(enqueuePendingMessage);
  const submitDraft = useCallback((source: 'enter_key' | 'send_button', latestMessage: string) => {
    // iOS can deliver the tap before React has acknowledged the latest input event, so
    // draft clearing must compare against the text being sent.
    flushSync(() => {
      onMessageChange(latestMessage);
    });
    const text = latestMessage.trim();
    if (!text && pendingAttachments.length === 0) return;
    if (queueFollowUp ? todo?.queueDisabled === true : followUpDisabled) {
      failSend('This chat cannot take a message right now. Try again in a moment.', text);
      return;
    }
    analyticsService.trackEvent(
      source === 'enter_key' ? 'chat_send_key_submit' : queueFollowUp ? 'chat_enqueue_button_clicked' : 'chat_send_button_clicked',
      {
        session_id: sessionId,
        message_length: text.length,
        ...(source === 'enter_key' ? { key: 'enter' } : {}),
        has_attachment: pendingAttachments.length > 0 ? 1 : 0,
        attachment_count: pendingAttachments.length,
      }
    );
    setSubmissionVersion(version => version + 1);
    setNotSent(null);
    clearTimeout(submitCheckTimerRef.current);
    submittedDraftRef.current = text ? { text, taken: false, at: Date.now() } : null;
    if (queueFollowUp) void enqueuePendingMessage?.(latestMessage);
    else onSendClick(latestMessage);
    if (!text) return;
    // A send path that returns without taking the draft and without reporting leaves the
    // text in the input. Say so instead of leaving the person to guess.
    let checks = 0;
    const check = () => {
      const submitted = submittedDraftRef.current;
      if (!submitted || submitted.taken || submitted.text !== text || draftRef.current.trim() !== text) return;
      if (isSendingRef.current && ++checks < 10) {
        submitCheckTimerRef.current = setTimeout(check, 1500);
        return;
      }
      if (!isSendingRef.current) failSend('This chat was not ready for the message. Press Enter to try again.', text);
    };
    submitCheckTimerRef.current = setTimeout(check, 1500);
  }, [pendingAttachments.length, enqueuePendingMessage, failSend, followUpDisabled, onMessageChange, onSendClick,
    queueFollowUp, sessionId, todo?.queueDisabled]);
  submitDraftRef.current = submitDraft;
  useEffect(() => subscribeChatSendFailure(sessionId, reason => {
    const submitted = submittedDraftRef.current;
    const text = submitted?.text ?? draftRef.current.trim();
    // The send path normally restores the draft itself; never leave the input empty after a failure.
    if (submitted && !draftRef.current.trim()) onMessageChange(submitted.text);
    failSend(reason, text, true);
  }), [failSend, onMessageChange, sessionId]);
  useEffect(() => {
    const draft = followUpMessage.trim();
    const submitted = submittedDraftRef.current;
    if (submitted) {
      if (!draft) submitted.taken = true;
      else if (submitted.taken && draft === submitted.text && Date.now() - submitted.at < 60_000) {
        // Taken, then handed back: the send failed without naming a reason.
        failSend('The computer did not confirm the message.', submitted.text);
        return;
      }
    }
    setNotSent(current => (current && current.text !== draft ? null : current));
  }, [failSend, followUpMessage]);
  useEffect(() => {
    clearTimeout(submitCheckTimerRef.current);
    submittedDraftRef.current = null;
    setNotSent(null);
    return () => clearTimeout(submitCheckTimerRef.current);
  }, [sessionId]);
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
    submitDraft('send_button', composerRef.current?.textContent ?? followUpMessage);
  }, [followUpMessage, submitDraft]);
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
  const suggestionsRow = showSuggestionsRow ? (
    <div className="min-w-0 [&:hover>.aglit-horizontal-scrollbar]:opacity-100 [&>.aglit-horizontal-scrollbar:disabled]:hidden">
      <div ref={suggestionsRef} className="-mx-1 overflow-x-auto overscroll-x-contain bg-transparent pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Suggested follow-ups" role="region" tabIndex={0}>
      <div className="flex w-max flex-nowrap items-center gap-2 px-1">
        {suggestedFollowUpAction}
        {showSuggestedFollowUps && suggestedFollowUps?.map(suggestion => (
          <SuggestedReplyChip
            key={suggestion}
            label={suggestion}
            onClick={() => onSendClick(suggestion)}
          />
        ))}
      </div>
      </div>
      <HorizontalScrollbar target={suggestionsRef} label="Scroll suggested replies" />
    </div>
  ) : null;
  return (
    <div
      className={`flex-shrink-0 ${isInlineLayout ? 'space-y-2' : 'space-y-4'}`}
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
        {/* Suggestions belong to the chat timeline slot only, never inside the composer. */}
        {suggestionsRow && suggestedFollowUpsContainer && createPortal(suggestionsRow, suggestedFollowUpsContainer)}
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
          <div className="chat-composer-attachments -mx-1 flex overflow-x-auto pb-2">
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
          <div className="chat-input-mobile-field group/model-shortcut relative flex-1">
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
            {/* The Reassign bar pops over the field while it is hovered or focused, or one of its menus is open:
                employee, model, reasoning, compaction, Reassign. Padding, not margin, keeps the hover unbroken. */}
            {taskReassignment ? <div data-swipe-ignore className="invisible absolute bottom-full left-0 right-0 z-40 pb-1 group-hover/model-shortcut:visible group-focus-within/model-shortcut:visible [&:has([aria-expanded=true])]:visible">
              <div className="rounded-lg border border-[var(--aglit-line-soft)] bg-white p-1 shadow-sm dark:bg-neutral-900">{taskReassignment}</div>
            </div> : modelPicker ? <ChatModelPicker key={sessionId} {...modelPicker} compact /> : null}
          </div>
          {/* Right buttons */}
          <div className="chat-input-mobile-actions flex items-center gap-1">
            {todo?.dialogProps && (
              <div
                className="relative inline-flex items-center"
                onPointerEnter={event => {
                  if (event.pointerType === 'mouse' && !queueDialogOpen && todo.dialogProps?.quickActions) {
                    setQuickActionsSession(sessionId);
                  }
                }}
                onPointerLeave={() => setQuickActionsSession(undefined)}
                onKeyDown={event => {
                  if (event.key === 'Escape' && quickActionsOpen) {
                    setQuickActionsSession(undefined);
                    event.stopPropagation();
                  }
                }}
              >
                <TodoChecklistButton
                  todos={todo.queuedMessages}
                  taskId={todo.taskId}
                  humanCompletedAt={todo.humanCompletedAt}
                  completionPending={todo.completionPending}
                  expanded={queueDialogOpen}
                  sizeClass={actionButtonSizeClass}
                  iconSize={actionIconSize + 2}
                  onClick={openChecklist}
                />
                {quickActionsOpen && (
                  <div className="absolute right-0 bottom-full z-20 w-max max-w-[min(24rem,calc(100vw-8rem))] pb-2">
                    <ResponsiveOverlaySurface className="flex !rounded-2xl flex-wrap items-center gap-2 p-2">
                      {todo.dialogProps.quickActions}
                    </ResponsiveOverlaySurface>
                  </div>
                )}
              </div>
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
                  className={`${isInlineLayout ? 'h-[11px] w-[11px]' : 'h-2.5 w-2.5'} rounded-sm bg-[var(--aglit-color-voice)]`}
                />
              </button>
            ) : (
              <>
                {primaryActionMode === 'enqueue' ? (
                  <button
                    onClick={handlePrimaryActionClick}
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
        {(notSent || startupStatusText) && (
        <div
          className="h-4 truncate px-2 text-xs leading-4 text-red-600 dark:text-red-300"
          style={{ marginTop: 2 }}
          data-send-state={notSent ? 'failed' : 'idle'}
        >
          {notSent ? (
            <span role="alert" title={`Not sent. ${notSent.reason}`}>Not sent. {notSent.reason}</span>
          ) : startupStatusText ? (
            <span role="status" data-startup-status className="text-neutral-500 dark:text-neutral-400" title={startupStatusText}>{startupStatusText}</span>
          ) : null}
        </div>
        )}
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
import { SuggestedReplyChip } from './SuggestedReplyChip';
