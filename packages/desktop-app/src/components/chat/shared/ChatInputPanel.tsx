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

import {
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { Provider, SessionTodoItem } from '@aglit-ai/types';
import { ListChecks, Loader2, Monitor, Paperclip, Plus, Send, Upload, X } from 'lucide-react';

import { useToast } from '../../../hooks/useToast';
import { useAttachmentStore } from '../../../stores/attachmentStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { useVoiceSession, useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { AppPickerDialog, type CapturedScreenshot } from '../AppPickerDialog';
import { PastedContentInput } from '../PastedContentInput';
import { VoiceWaveButton } from '../voice/VoiceWaveButton';
import { TodoListDialog, type TodoListDialogProps } from './TodoListDialog';

interface ProviderOption {
  value: Provider;
  label: string;
}

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB

const formatFileSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const formatted =
    value >= 10 || unitIndex === 0 ? Math.round(value).toString() : value.toFixed(1);
  return `${formatted} ${units[unitIndex]}`;
};

const buildAttachmentFromFile = (file: File) => {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      error: `Attachments must be smaller than ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`,
    } as const;
  }
  const previewUrl = URL.createObjectURL(file);
  const trimmedName =
    typeof file.name === 'string' && file.name.trim().length > 0 ? file.name.trim() : null;
  return {
    attachment: {
      file,
      previewUrl,
      name: trimmedName ?? 'attachment',
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
    },
  } as const;
};

const buildAttachmentFromScreenshot = (screenshot: CapturedScreenshot) => {
  const byteCharacters = atob(screenshot.data);
  const byteNumbers = new Array(byteCharacters.length);
  for (let i = 0; i < byteCharacters.length; i++) {
    byteNumbers[i] = byteCharacters.charCodeAt(i);
  }
  const byteArray = new Uint8Array(byteNumbers);
  const blob = new Blob([byteArray], { type: screenshot.mimeType });

  const timestamp = Date.now();
  const baseAppName =
    typeof screenshot.appName === 'string' && screenshot.appName.trim()
      ? screenshot.appName.trim()
      : 'App';
  const sanitizedAppName = baseAppName.replace(/[^a-zA-Z0-9]/g, '-');
  const filename = `${sanitizedAppName}-screenshot-${timestamp}.png`;
  const file = new File([blob], filename, { type: screenshot.mimeType });

  if (file.size > MAX_ATTACHMENT_BYTES) {
    return {
      error: `Screenshot is too large (${formatFileSize(file.size)}). Maximum size is ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`,
    } as const;
  }

  const previewUrl = URL.createObjectURL(file);
  const normalizedAppId =
    typeof screenshot.appId === 'string' && screenshot.appId.trim().length > 0
      ? screenshot.appId.trim()
      : undefined;
  const normalizedAppName =
    typeof screenshot.appName === 'string' && screenshot.appName.trim().length > 0
      ? screenshot.appName.trim()
      : undefined;
  const normalizedWindowId =
    typeof screenshot.windowId === 'string' && screenshot.windowId.trim().length > 0
      ? screenshot.windowId.trim()
      : undefined;
  const normalizedWindowName = (() => {
    if (typeof screenshot.windowName === 'string' && screenshot.windowName.trim().length > 0) {
      return screenshot.windowName.trim();
    }
    if (typeof screenshot.windowTitle === 'string' && screenshot.windowTitle.trim().length > 0) {
      return screenshot.windowTitle.trim();
    }
    return undefined;
  })();
  const normalizedAppIcon =
    typeof screenshot.appIcon === 'string' && screenshot.appIcon.trim().length > 0
      ? screenshot.appIcon
      : undefined;

  const attachment = {
    file,
    previewUrl,
    name: filename,
    mimeType: screenshot.mimeType,
    size: file.size,
    ...(normalizedAppId ? { appId: normalizedAppId } : {}),
    ...(normalizedAppName ? { appName: normalizedAppName } : {}),
    ...(normalizedWindowId ? { windowId: normalizedWindowId } : {}),
    ...(normalizedWindowName ? { windowName: normalizedWindowName } : {}),
    ...(normalizedAppIcon ? { appIcon: normalizedAppIcon } : {}),
  };

  return { attachment } as const;
};

export type RecordingState =
  | 'idle'
  | 'starting'
  | 'connecting'
  | 'recording'
  | 'processing'
  | 'error';

/** Attachment related props - only callbacks, summary is read from store */
export interface AttachmentProps {
  /** Ref for the hidden file input */
  fileInputRef: RefObject<HTMLInputElement | null>;
  /** Callback when a file is selected */
  onFileSelect: (event: ChangeEvent<HTMLInputElement>) => void;
  /** Callback when attachment button is clicked (opens file picker) */
  onAttachmentClick: () => void;
  /** Callback when "Select App" is clicked (app screenshot capture) */
  onSelectAppClick?: () => void;
  /** Callback when attachment is removed */
  onAttachmentRemove?: () => void;
}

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

/** Provider selection props (optional) */
export interface ProviderSelectorProps {
  /** Available provider options */
  providerOptions: ProviderOption[];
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
  /** Helper text shown below the input */
  followUpHelperText?: string;
  /** Layout mode */
  layout?: 'default' | 'inline';
  /**
   * Override for isSending/isStreaming state. When provided, uses this instead of
   * reading from sessionStreamingStore. Useful for local loading states (hydration).
   */
  isLoadingOverride?: boolean;
  // Grouped props
  /** Attachment props (optional, defaults to built-in attachment controller) */
  attachment?: AttachmentProps;
  /** Todo/queue props (optional) */
  todo?: TodoProps;
  /** Suggestion props (optional) */
  suggestions?: SuggestionProps;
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
  followUpHelperText,
  layout,
  isLoadingOverride,
  attachment,
  todo,
  suggestions,
  provider,
}: ChatInputPanelProps) {
  const { t } = useTypedTranslation();
  const { error: showError } = useToast();
  const requestVoiceStart = useVoiceSessionStore(state => state.requestVoiceStart);
  const requestVoiceStop = useVoiceSessionStore(state => state.requestVoiceStop);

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
  const isVoiceMode = voiceState.isVoiceMode;

  // Attachment summary from attachmentStore (keyed by sessionId)
  const getAttachmentSummary = useAttachmentStore(state => state.getAttachmentSummary);
  const setPendingAttachment = useAttachmentStore(state => state.setPendingAttachment);
  const clearPendingAttachment = useAttachmentStore(state => state.clearPendingAttachment);
  const attachedInput = useMemo(
    () => getAttachmentSummary(sessionId),
    [getAttachmentSummary, sessionId]
  );

  // Session active/streaming state from sessionStreamingStore
  const isActiveFromStore = useSessionStreamingStore(state => state.isActive);
  const activeSessionEntry = useSessionStreamingStore(state => state.activeSessions[sessionId]);

  // Derive streaming and session active states
  const isSessionActive = useMemo(() => {
    return isActiveFromStore(sessionId);
  }, [isActiveFromStore, sessionId]);

  const isStreaming = useMemo(() => {
    // Use override if provided (for local loading states like hydration)
    if (isLoadingOverride !== undefined) return isLoadingOverride;
    return activeSessionEntry?.isStreaming ?? false;
  }, [isLoadingOverride, activeSessionEntry?.isStreaming]);

  // isSending is effectively the same as isStreaming for UI purposes
  const isSending = isStreaming;

  // ============================================================================
  // Component state
  // ============================================================================

  const [queueDialogOpen, setQueueDialogOpen] = useState(false);
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [appPickerOpen, setAppPickerOpen] = useState(false);
  const attachmentMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const externalQueueSignalRef = useRef<number | null>(null);
  const handleMicrophoneClick = useCallback(() => {
    if (recordingState === 'idle') {
      requestVoiceStart(sessionId);
      return;
    }
    if (recordingState === 'recording') {
      requestVoiceStop(sessionId);
    }
  }, [recordingState, requestVoiceStart, requestVoiceStop, sessionId]);

  const hasAttachment = Boolean(attachedInput);
  const trimmedMessage = followUpMessage.trim();
  const hasSuggestedFollowUps = Boolean(suggestions?.suggestedFollowUps?.length);
  const canQueueCurrentMessage =
    !todo?.queueing && todo?.queueDisabled !== true && trimmedMessage.length > 0;

  // Close attachment menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (attachmentMenuRef.current && !attachmentMenuRef.current.contains(event.target as Node)) {
        setAttachmentMenuOpen(false);
      }
    };

    if (attachmentMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [attachmentMenuOpen]);

  // Handle external queue dialog signal
  useEffect(() => {
    if (typeof todo?.queueDialogSignal !== 'number') return;
    if (externalQueueSignalRef.current === null) {
      externalQueueSignalRef.current = todo.queueDialogSignal;
      return;
    }
    if (todo.queueDialogSignal !== externalQueueSignalRef.current) {
      externalQueueSignalRef.current = todo.queueDialogSignal;
      setQueueDialogOpen(true);
    }
  }, [todo?.queueDialogSignal]);

  const handleFileSelectInternal = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files;
      if (!files || files.length === 0) {
        return;
      }
      const file = files[0];
      const result = buildAttachmentFromFile(file);
      if ('error' in result) {
        showError(result.error ?? 'Attachment error');
        event.target.value = '';
        clearPendingAttachment(sessionId);
        return;
      }
      setPendingAttachment(sessionId, result.attachment);
      event.target.value = '';
    },
    [clearPendingAttachment, sessionId, setPendingAttachment, showError]
  );

  const handleAttachmentCapturedInternal = useCallback(
    (screenshot: CapturedScreenshot) => {
      const result = buildAttachmentFromScreenshot(screenshot);
      if ('error' in result) {
        showError(result.error ?? 'Attachment error');
        return;
      }
      setPendingAttachment(sessionId, result.attachment);
      setAppPickerOpen(false);
    },
    [sessionId, setPendingAttachment, showError]
  );

  const defaultAttachment: AttachmentProps = useMemo(
    () => ({
      fileInputRef,
      onFileSelect: handleFileSelectInternal,
      onAttachmentClick: () => fileInputRef.current?.click(),
      onSelectAppClick: () => setAppPickerOpen(true),
      onAttachmentRemove: () => clearPendingAttachment(sessionId),
    }),
    [clearPendingAttachment, handleFileSelectInternal, sessionId]
  );

  const resolvedAttachment = attachment ?? defaultAttachment;

  const handleAttachmentButtonClick = useCallback(() => {
    const hasAppCapture = Boolean(resolvedAttachment?.onSelectAppClick ?? true);
    if (hasAppCapture) {
      setAttachmentMenuOpen(prev => !prev);
      return;
    }
    if (resolvedAttachment?.onAttachmentClick) {
      resolvedAttachment.onAttachmentClick();
      return;
    }
    fileInputRef.current?.click();
  }, [resolvedAttachment?.onAttachmentClick, resolvedAttachment?.onSelectAppClick]);

  const handleUploadFileClick = useCallback(() => {
    setAttachmentMenuOpen(false);
    if (resolvedAttachment?.onAttachmentClick) {
      resolvedAttachment.onAttachmentClick();
    } else {
      fileInputRef.current?.click();
    }
  }, [resolvedAttachment?.onAttachmentClick]);

  const handleSelectAppClick = useCallback(() => {
    setAttachmentMenuOpen(false);
    if (resolvedAttachment?.onSelectAppClick) {
      resolvedAttachment.onSelectAppClick();
    } else {
      setAppPickerOpen(true);
    }
  }, [resolvedAttachment?.onSelectAppClick]);

  const handleQueueButton = useCallback(() => {
    if (canQueueCurrentMessage && isSessionActive && todo?.onEnqueueClick) {
      todo.onEnqueueClick();
    } else {
      setQueueDialogOpen(true);
    }
  }, [canQueueCurrentMessage, isSessionActive, todo]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (isSessionActive && todo?.onEnqueueClick && trimmedMessage.length > 0) {
          todo.onEnqueueClick();
        } else if (!followUpDisabled) {
          onSendClick();
        }
      }
    },
    [isSessionActive, todo, trimmedMessage.length, followUpDisabled, onSendClick]
  );

  const handleCloseQueueDialog = useCallback(() => {
    setQueueDialogOpen(false);
  }, []);

  const textareaBaseClasses =
    'flex-1 bg-slate-700/40 border border-slate-500/50 rounded-xl text-sm text-slate-50 placeholder-slate-200/80 focus:outline-none focus:border-sky-400/70 focus:ring-2 focus:ring-sky-500/30 resize-none shadow-inner transition-colors pointer-events-auto';
  const hasContent = followUpMessage.trim().length > 0;
  const textareaSizeClasses = hasContent
    ? 'min-h-[2rem] max-h-[6rem] px-3 py-1.5 overflow-y-auto'
    : 'h-8 px-3 py-1.5 overflow-hidden';

  const isInlineLayout = layout === 'inline';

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
                onClick={() => suggestions.onSuggestionClick!(suggestion)}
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
    <div className={`flex-shrink-0 ${isInlineLayout ? 'space-y-1 pb-2' : 'space-y-4'}`}>
      {/* Provider selector */}
      {provider?.onProviderChange && provider.currentProvider && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-slate-300 uppercase tracking-wide">
            {t('chat.provider')}
          </span>
          <div className="flex gap-2 flex-wrap">
            {provider.providerOptions.map(option => (
              <button
                key={option.value}
                onClick={() => provider.onProviderChange!(option.value)}
                className={`px-3 py-2 rounded-lg border text-xs font-semibold transition-colors ${
                  provider.currentProvider === option.value
                    ? 'border-blue-400/70 bg-blue-500/20 text-blue-100 shadow-[0_0_14px_rgba(59,130,246,0.25)]'
                    : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:border-blue-400/40 hover:text-blue-100'
                }`}
                disabled={isSending || isStreaming}
                type="button"
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={isInlineLayout ? 'space-y-1' : 'space-y-2'}>
        {renderSuggestionChips()}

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
          <div className="flex items-center gap-1">
            <div ref={attachmentMenuRef} className="relative">
              <button
                onClick={handleAttachmentButtonClick}
                disabled={isSending || isStreaming}
                className={`relative inline-flex h-8 w-8 items-center justify-center rounded-full border transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                  hasAttachment || attachmentMenuOpen
                    ? 'border-sky-400/70 bg-sky-500/20 text-sky-100 shadow-[0_0_14px_rgba(56,189,248,0.35)] hover:bg-sky-500/30 hover:text-white'
                    : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:bg-slate-700/80 hover:text-white'
                }`}
                type="button"
                aria-label={t('chat.attachContent')}
                title={t('chat.attachContent')}
              >
                <Paperclip size={14} />
                {hasAttachment ? (
                  <span className="absolute -right-1 -top-1 inline-flex h-2 w-2 rounded-full bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.55)]" />
                ) : null}
              </button>

              {/* Attachment dropdown menu */}
              {attachmentMenuOpen && resolvedAttachment.onSelectAppClick && (
                <div className="absolute bottom-full left-0 mb-2 w-48 rounded-lg border border-slate-600/60 bg-slate-800/95 shadow-[0_0_20px_rgba(0,0,0,0.4)] backdrop-blur-sm overflow-hidden z-50">
                  <button
                    type="button"
                    onClick={handleUploadFileClick}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                  >
                    <Upload size={16} className="text-sky-300" />
                    {t('chat.uploadFile')}
                  </button>
                  <button
                    type="button"
                    onClick={handleSelectAppClick}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                  >
                    <Monitor size={16} className="text-sky-300" />
                    {t('chat.captureApp')}
                  </button>
                </div>
              )}
            </div>

            <VoiceWaveButton
              onClick={handleMicrophoneClick}
              disabled={(isSending || isStreaming) && recordingState === 'idle'}
              recordingState={recordingState}
              audioLevel={audioLevel}
              size={32}
              isVoiceMode={isVoiceMode}
            />
          </div>

          {/* Input */}
          <PastedContentInput
            value={followUpMessage}
            onChange={onMessageChange}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className={`${textareaBaseClasses} ${textareaSizeClasses}`}
          />
          <input
            ref={resolvedAttachment.fileInputRef}
            type="file"
            onChange={resolvedAttachment.onFileSelect}
            className="hidden"
            accept="*/*"
          />

          {/* Right buttons */}
          <div className="flex items-center gap-1">
            {/* + button to enqueue message (only when session is active) */}
            {isSessionActive && todo?.onEnqueueClick && (
              <button
                onClick={todo.onEnqueueClick}
                disabled={todo.queueDisabled || !followUpMessage?.trim()}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-sky-400/60 bg-sky-500/20 text-sky-300 transition-all hover:bg-sky-500/30 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-60"
                type="button"
                aria-label={t('chat.addToQueue')}
                title={t('chat.addMessageToQueue')}
              >
                <Plus size={14} />
              </button>
            )}

            {/* Todo list button (always visible) */}
            {todo?.onQueueClick && (
              <button
                onClick={handleQueueButton}
                disabled={todo.queueing}
                className={`relative inline-flex h-8 w-8 items-center justify-center rounded-full border transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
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
                  <ListChecks size={14} />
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
              <>
                {isSessionActive && followUpMessage?.trim() && todo?.onQueuePendingMessage && (
                  <button
                    onClick={todo.onQueuePendingMessage}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 text-white transition-all duration-200 shadow-[0_0_28px_rgba(59,130,246,0.55)] hover:shadow-[0_0_45px_rgba(59,130,246,0.8)] ring-2 ring-offset-2 ring-offset-slate-950 ring-sky-300/60 animate-pulse-glow"
                    type="button"
                    aria-label={t('chat.queueMessage')}
                    title="Queue message for AI"
                  >
                    <Send size={14} />
                  </button>
                )}
                <button
                  onClick={onAbort}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-r from-red-600 via-rose-500 to-orange-400 text-white shadow-[0_0_20px_rgba(248,113,113,0.35)] hover:shadow-[0_0_35px_rgba(248,113,113,0.55)] transition-all"
                  type="button"
                  aria-label={t('chat.terminateRequest')}
                >
                  <span className="h-2.5 w-2.5 rounded-sm bg-white" />
                </button>
              </>
            ) : (
              <button
                onClick={onSendClick}
                disabled={followUpDisabled}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 text-white transition-all duration-200 ${
                  followUpDisabled
                    ? 'cursor-not-allowed shadow-[0_0_14px_rgba(59,130,246,0.35)]'
                    : 'shadow-[0_0_28px_rgba(59,130,246,0.55)] hover:shadow-[0_0_45px_rgba(59,130,246,0.8)] ring-2 ring-offset-2 ring-offset-slate-950 ring-sky-300/60 animate-pulse-glow'
                }`}
                type="button"
                aria-label={t('chat.sendFollowUp')}
              >
                <Send size={14} />
              </button>
            )}
          </div>
        </div>

        {/* Attachment preview */}
        {hasAttachment && attachedInput ? (
          <div
            className={`flex items-center gap-2 rounded-lg border border-sky-400/40 bg-sky-500/10 text-xs text-sky-100 ${isInlineLayout ? 'px-2 py-1' : 'px-3 py-2'}`}
          >
            {attachedInput.icon ? (
              <img
                src={attachedInput.icon}
                alt=""
                className="h-6 w-6 flex-shrink-0 rounded-lg object-contain border border-sky-400/40"
              />
            ) : (
              <Paperclip size={14} className="flex-shrink-0 text-sky-200" />
            )}
            <div className="flex-1 min-w-0">
              <span className="block truncate">{attachedInput.name}</span>
              {attachedInput.subtitle ? (
                <span className="block truncate text-[11px] text-sky-200/70">
                  {attachedInput.subtitle}
                </span>
              ) : null}
            </div>
            {attachedInput.sizeLabel ? (
              <span className="text-[11px] text-sky-200/80">{attachedInput.sizeLabel}</span>
            ) : null}
            {resolvedAttachment.onAttachmentRemove ? (
              <button
                onClick={resolvedAttachment.onAttachmentRemove}
                type="button"
                className="rounded-full p-1 text-sky-200/80 transition-colors hover:bg-sky-500/20 hover:text-white"
                aria-label={t('chat.removeAttachment')}
                title={t('chat.removeAttachment')}
              >
                <X size={12} />
              </button>
            ) : null}
          </div>
        ) : null}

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

      <AppPickerDialog
        isOpen={appPickerOpen}
        onClose={() => setAppPickerOpen(false)}
        onScreenshotCaptured={handleAttachmentCapturedInternal}
      />
    </div>
  );
});
