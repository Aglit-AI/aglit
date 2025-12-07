import {
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import type {
  Provider,
  SessionTodoItem,
  SessionTodoProof,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  CheckCircle2,
  ChevronUp,
  Circle,
  CircleDot,
  ExternalLink,
  ListChecks,
  Loader2,
  Mic,
  Monitor,
  Paperclip,
  Plus,
  Send,
  Square,
  Upload,
  X,
  XCircle,
} from 'lucide-react';

import { Dialog } from '../Dialog';
import { PastedContentInput } from './PastedContentInput';
import { ToolLiveStreamPreview } from './live-stream/ToolLiveStreamPreview';

/** Helper to extract frame path from tool execution result */
function getFramePathFromExecution(execution: ToolExecutionRecord | null): string | null {
  if (!execution?.result) return null;
  const meta = (execution.result as any)?._meta;
  // Prefer afterFrame over latestFrame
  const framePath = meta?.afterFrame?.path ?? meta?.latestFrame?.path;
  if (!framePath) return null;
  return framePath as string;
}

interface ProviderOption {
  value: Provider;
  label: string;
}

type RecordingState = 'idle' | 'recording' | 'processing' | 'error';

interface ChatFollowUpPanelProps {
  providerOptions: ProviderOption[];
  currentProvider?: Provider;
  onProviderChange?: (provider: Provider) => void;
  isSending: boolean;
  isStreaming: boolean;
  showUnsafeWarning: boolean;
  followUpMessage: string;
  placeholder: string;
  onMessageChange: (value: string) => void;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileSelect: (event: ChangeEvent<HTMLInputElement>) => void;
  onAttachmentClick: () => void;
  onSelectAppClick?: () => void;
  attachedInput?: {
    name: string;
    sizeLabel?: string | null;
    icon?: string | null;
    subtitle?: string | null;
  } | null;
  onAttachmentRemove?: () => void;
  onAbort?: () => void;
  onMicrophoneClick: () => void;
  recordingState: RecordingState;
  onSendClick: () => void;
  followUpDisabled: boolean;
  followUpHelperText?: string;
  layout?: 'default' | 'inline';
  suggestedFollowUps?: string[];
  onSuggestionClick?: (value: string) => void;
  onQueueClick?: () => void | Promise<void>;
  /** Callback when user clicks the + button to enqueue current message */
  onEnqueueClick?: () => void | Promise<void>;
  queueDisabled?: boolean;
  queueing?: boolean;
  queuedMessages?: SessionTodoItem[];
  queuedPendingCount?: number;
  /** Whether the session is currently active/running */
  isSessionActive?: boolean;
  /** Callback when user clicks on a proof to view tool execution details */
  onViewProof?: (proof: SessionTodoProof) => void;
  /** Callback when user clicks to cancel a todo item */
  onCancelTodo?: (todoId: string) => void | Promise<void>;
  /** Tool executions for the current session - used to look up proof frames */
  toolExecutions?: ToolExecutionRecord[];
  /** Function to resolve asset paths to URLs for display */
  resolveAssetUrl?: (path: string) => string;
}

export const ChatFollowUpPanel = memo(function ChatFollowUpPanel({
  providerOptions,
  currentProvider,
  onProviderChange,
  isSending,
  isStreaming,
  showUnsafeWarning,
  followUpMessage,
  placeholder,
  onMessageChange,
  fileInputRef,
  onFileSelect,
  onAttachmentClick,
  onSelectAppClick,
  attachedInput,
  onAttachmentRemove,
  onAbort,
  onMicrophoneClick,
  recordingState,
  onSendClick,
  followUpDisabled,
  followUpHelperText,
  layout = 'default',
  suggestedFollowUps,
  onSuggestionClick,
  onQueueClick,
  onEnqueueClick,
  queueDisabled,
  queueing = false,
  queuedMessages,
  queuedPendingCount = 0,
  isSessionActive = false,
  onViewProof,
  onCancelTodo,
  toolExecutions = [],
  resolveAssetUrl,
}: ChatFollowUpPanelProps) {
  const [queueDialogOpen, setQueueDialogOpen] = useState(false);
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [showAllTodos, setShowAllTodos] = useState(false);
  const attachmentMenuRef = useRef<HTMLDivElement>(null);
  const todoListRef = useRef<HTMLDivElement>(null);
  const hasAttachment = Boolean(attachedInput);

  // Number of recent tasks to show by default (lazy loading)
  const VISIBLE_TODO_COUNT = 4;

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

  // Scroll to bottom when dialog opens or todos change
  useLayoutEffect(() => {
    if (queueDialogOpen && todoListRef.current) {
      // Small delay to ensure content is rendered
      requestAnimationFrame(() => {
        todoListRef.current?.scrollTo({
          top: todoListRef.current.scrollHeight,
          behavior: 'smooth',
        });
      });
    }
  }, [queueDialogOpen, queuedMessages?.length]);

  // Reset showAllTodos when dialog closes
  useEffect(() => {
    if (!queueDialogOpen) {
      setShowAllTodos(false);
    }
  }, [queueDialogOpen]);

  // Get visible todos - show last N by default, or all if expanded
  const getVisibleTodos = useCallback(() => {
    if (!queuedMessages || queuedMessages.length === 0) return [];
    if (showAllTodos || queuedMessages.length <= VISIBLE_TODO_COUNT) {
      return queuedMessages;
    }
    // Show last VISIBLE_TODO_COUNT items
    return queuedMessages.slice(-VISIBLE_TODO_COUNT);
  }, [queuedMessages, showAllTodos, VISIBLE_TODO_COUNT]);

  const visibleTodos = getVisibleTodos();
  const hiddenCount = (queuedMessages?.length ?? 0) - visibleTodos.length;

  const handleAttachmentButtonClick = () => {
    // If onSelectAppClick is available, show the menu; otherwise, directly open file picker
    if (onSelectAppClick) {
      setAttachmentMenuOpen(prev => !prev);
    } else {
      onAttachmentClick();
    }
  };

  const handleUploadFileClick = () => {
    setAttachmentMenuOpen(false);
    onAttachmentClick();
  };

  const handleSelectAppClick = () => {
    setAttachmentMenuOpen(false);
    onSelectAppClick?.();
  };

  const textareaBaseClasses =
    'w-full bg-slate-700/40 border border-slate-500/50 rounded-xl text-sm text-slate-50 placeholder-slate-200/80 focus:outline-none focus:border-sky-400/70 focus:ring-2 focus:ring-sky-500/30 resize-none shadow-inner transition-colors pointer-events-auto';
  const textareaSizeClasses =
    layout === 'inline'
      ? 'min-h-[6rem] sm:min-h-[7rem] px-3 sm:px-4 pt-3 pb-14'
      : 'h-16 sm:h-20 px-3 sm:px-4 pt-2.5 pb-10';

  const trimmedMessage = followUpMessage.trim();
  const hasSuggestedFollowUps = Array.isArray(suggestedFollowUps) && suggestedFollowUps.length > 0;
  const hasQueuedMessages = Array.isArray(queuedMessages) && queuedMessages.length > 0;
  const canQueueCurrentMessage = !queueing && queueDisabled !== true && trimmedMessage.length > 0;

  const handleQueueButton = () => {
    // If there's a message to queue and session is active, use the unified execute tool API path
    if (canQueueCurrentMessage && isSessionActive && onEnqueueClick) {
      onEnqueueClick();
    } else {
      // Otherwise just open the dialog to view todos
      setQueueDialogOpen(true);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Enter without Shift sends the message or enqueues if session is active
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      // Priority: If session is active, queue the message instead of sending
      // This ensures messages don't start a new session while one is running
      if (isSessionActive && onEnqueueClick && trimmedMessage.length > 0) {
        onEnqueueClick();
      } else if (!followUpDisabled) {
        onSendClick();
      }
      // Removed legacy canQueueCurrentMessage path - all queueing goes through onEnqueueClick
    }
    // Shift+Enter allows new line (handled by PastedContentInput)
  };

  const formatTimestamp = (value: string) => {
    try {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        return '';
      }
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  /** Render status icon based on todo status */
  const renderStatusIcon = (status: SessionTodoItem['status']) => {
    switch (status) {
      case 'completed':
        return <CheckCircle2 className="h-4 w-4 text-emerald-400" />;
      case 'cancelled':
        return <XCircle className="h-4 w-4 text-rose-400" />;
      case 'in_progress':
      case 'processing':
        return <CircleDot className="h-4 w-4 text-sky-400 animate-pulse" />;
      case 'pending':
      default:
        return <Circle className="h-4 w-4 text-slate-400" />;
    }
  };

  /** Get status label text */
  const getStatusLabel = (status: SessionTodoItem['status'], item?: SessionTodoItem) => {
    switch (status) {
      case 'completed':
        return 'Done';
      case 'cancelled': {
        // Show specific label based on cancelled type
        const cancelledType = item?.cancelledType;
        if (cancelledType === 'not_possible') return 'Not Possible';
        if (cancelledType === 'no_longer_needed') return 'No Longer Needed';
        if (cancelledType === 'user_cancelled') return 'Cancelled';
        if (cancelledType === 'blocked') return 'Blocked';
        if (cancelledType === 'error') return 'Error';
        return 'Cancelled';
      }
      case 'in_progress':
        return 'In Progress';
      case 'processing':
        return 'Processing';
      case 'pending':
      default:
        return 'Pending';
    }
  };

  /** Find tool execution by ID and get its frame thumbnail URL */
  const getProofThumbnailUrl = (proof: SessionTodoProof): string | null => {
    const execution = toolExecutions.find(e => e.id === proof.id);
    if (!execution) return null;
    const framePath = getFramePathFromExecution(execution);
    if (!framePath || !resolveAssetUrl) return null;
    return resolveAssetUrl(framePath);
  };

  const renderSuggestionChips = () => {
    if (!hasSuggestedFollowUps || !onSuggestionClick) {
      return null;
    }
    return (
      <div className="flex flex-col gap-2">
        <div className="-mx-1 flex overflow-x-auto pb-1">
          <div className="flex flex-nowrap items-center gap-2 px-1">
            {suggestedFollowUps.map((suggestion, index) => (
              <button
                key={`${suggestion}-${index}`}
                type="button"
                onClick={() => onSuggestionClick(suggestion)}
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
    <div className="lex-shrink-0 space-y-4">
      {onProviderChange && currentProvider && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-slate-300 uppercase tracking-wide">
            Provider
          </span>
          <div className="flex gap-2 flex-wrap">
            {providerOptions.map(option => (
              <button
                key={option.value}
                onClick={() => onProviderChange(option.value)}
                className={`px-3 py-2 rounded-lg border text-xs font-semibold transition-colors ${
                  currentProvider === option.value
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

      <div className="space-y-2">
        {renderSuggestionChips()}
        {showUnsafeWarning && (
          <div className="px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg">
            <p className="text-xs text-amber-200/90">
              Please confirm that you are okay with sending this data to{' '}
              {currentProvider === 'claude'
                ? 'Anthropic'
                : currentProvider === 'gemini'
                  ? 'Google'
                  : 'OpenAI'}{' '}
              before sending.
            </p>
          </div>
        )}
        <div className="relative">
          <PastedContentInput
            value={followUpMessage}
            onChange={onMessageChange}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className={`${textareaBaseClasses} ${textareaSizeClasses}`}
          />
          <input
            ref={fileInputRef}
            type="file"
            onChange={onFileSelect}
            className="hidden"
            accept="*/*"
          />

          {/* Invisible blocker to prevent textarea from capturing clicks in button area */}
          <div className="pointer-events-auto absolute bottom-0 left-0 h-16 z-40" />

          <div className="pointer-events-none absolute bottom-3 left-3 z-50 flex items-center gap-2">
            <div ref={attachmentMenuRef} className="relative">
              <button
                onClick={handleAttachmentButtonClick}
                disabled={isSending || isStreaming}
                className={`pointer-events-auto relative inline-flex h-9 w-9 items-center justify-center rounded-full border transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                  hasAttachment || attachmentMenuOpen
                    ? 'border-sky-400/70 bg-sky-500/20 text-sky-100 shadow-[0_0_14px_rgba(56,189,248,0.35)] hover:bg-sky-500/30 hover:text-white'
                    : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:bg-slate-700/80 hover:text-white'
                }`}
                type="button"
                aria-label="Attach content"
                title="Attach content"
              >
                <Paperclip size={16} />
                {hasAttachment ? (
                  <span className="absolute -right-1 -top-1 inline-flex h-2.5 w-2.5 rounded-full bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.55)]" />
                ) : null}
              </button>

              {/* Attachment dropdown menu */}
              {attachmentMenuOpen && onSelectAppClick && (
                <div className="pointer-events-auto absolute bottom-full left-0 mb-2 w-48 rounded-lg border border-slate-600/60 bg-slate-800/95 shadow-[0_0_20px_rgba(0,0,0,0.4)] backdrop-blur-sm overflow-hidden">
                  <button
                    type="button"
                    onClick={handleUploadFileClick}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                  >
                    <Upload size={16} className="text-sky-300" />
                    Upload File
                  </button>
                  <button
                    type="button"
                    onClick={handleSelectAppClick}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                  >
                    <Monitor size={16} className="text-sky-300" />
                    Capture App
                  </button>
                </div>
              )}
            </div>
            <button
              onClick={onMicrophoneClick}
              disabled={isSending || isStreaming || recordingState === 'processing'}
              className={`pointer-events-auto inline-flex h-9 w-9 items-center justify-center rounded-full border border-slate-600/60 transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                recordingState === 'recording'
                  ? 'bg-red-600 text-white animate-pulse shadow-[0_0_20px_rgba(220,38,38,0.5)]'
                  : 'bg-slate-800/60 text-slate-200 hover:bg-slate-700/80 hover:text-white'
              }`}
              type="button"
              aria-label={recordingState === 'recording' ? 'Stop recording' : 'Start voice input'}
              title={recordingState === 'recording' ? 'Stop recording' : 'Start voice input'}
            >
              {recordingState === 'recording' ? <Square size={16} /> : <Mic size={16} />}
            </button>
          </div>

          <div className="pointer-events-none absolute bottom-4 right-3 flex items-center gap-2">
            {/* + button to enqueue message (only when session is active) */}
            {isSessionActive && onEnqueueClick && (
              <button
                onClick={onEnqueueClick}
                disabled={queueDisabled || !followUpMessage?.trim()}
                className="pointer-events-auto inline-flex h-9 w-9 items-center justify-center rounded-full border border-sky-400/60 bg-sky-500/20 text-sky-300 transition-all hover:bg-sky-500/30 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-60"
                type="button"
                aria-label="Add to queue"
                title="Add message to queue"
              >
                <Plus size={16} />
              </button>
            )}
            {/* Todo list button (always visible) */}
            <button
              onClick={onQueueClick ? handleQueueButton : undefined}
              disabled={queueing || !onQueueClick}
              className={`pointer-events-auto relative inline-flex h-9 w-9 items-center justify-center rounded-full border transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
                queuedPendingCount > 0
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-300 animate-pulse shadow-[0_0_20px_rgba(56,189,248,0.4)]'
                  : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:bg-slate-700/80 hover:text-white'
              }`}
              type="button"
              aria-label="View checklist"
              title="View checklist"
            >
              {queueing ? <Loader2 className="h-4 w-4 animate-spin" /> : <ListChecks size={16} />}
              {queuedPendingCount > 0 ? (
                <span className="absolute -right-1 -top-1 inline-flex min-h-[18px] min-w-[18px] items-center justify-center rounded-full bg-sky-400 px-1 text-[11px] font-semibold text-slate-900 shadow-[0_0_8px_rgba(56,189,248,0.45)]">
                  {queuedPendingCount}
                </span>
              ) : null}
            </button>
            {/* Stop button or Send button */}
            {onAbort ? (
              <button
                onClick={onAbort}
                className="pointer-events-auto inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-red-600 via-rose-500 to-orange-400 text-white shadow-[0_0_20px_rgba(248,113,113,0.35)] hover:shadow-[0_0_35px_rgba(248,113,113,0.55)] transition-all"
                type="button"
                aria-label="Terminate request"
              >
                <span className="h-3 w-3 rounded-sm bg-white" />
              </button>
            ) : (
              <button
                onClick={onSendClick}
                disabled={followUpDisabled}
                className={`pointer-events-auto inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 text-white transition-all duration-200 ${
                  followUpDisabled
                    ? 'cursor-not-allowed shadow-[0_0_14px_rgba(59,130,246,0.35)]'
                    : 'shadow-[0_0_28px_rgba(59,130,246,0.55)] hover:shadow-[0_0_45px_rgba(59,130,246,0.8)] ring-2 ring-offset-2 ring-offset-slate-950 ring-sky-300/60 animate-pulse-glow'
                }`}
                type="button"
                aria-label="Send follow-up"
              >
                <Send size={16} />
              </button>
            )}
          </div>
        </div>
        {hasAttachment && attachedInput ? (
          <div className="flex items-center gap-2 rounded-lg border border-sky-400/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-100">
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
            {onAttachmentRemove ? (
              <button
                onClick={onAttachmentRemove}
                type="button"
                className="rounded-full p-1 text-sky-200/80 transition-colors hover:bg-sky-500/20 hover:text-white"
                aria-label="Remove attachment"
                title="Remove attachment"
              >
                <X size={12} />
              </button>
            ) : null}
          </div>
        ) : null}
        {followUpHelperText ? <p className="text-xs text-slate-400">{followUpHelperText}</p> : null}
      </div>
      <Dialog
        isOpen={queueDialogOpen}
        onClose={() => setQueueDialogOpen(false)}
        title="Session Todo List"
        maxWidth="3xl"
      >
        <p className="text-sm text-slate-200/80">
          Tasks to complete before the session can be finalized. Completed items show proof of
          completion.
        </p>
        {hasQueuedMessages ? (
          <div className="mt-4 overflow-hidden rounded-xl border border-slate-700/70 bg-slate-900/60">
            {/* Show more button when there are hidden items */}
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAllTodos(true)}
                className="flex w-full items-center justify-center gap-2 border-b border-slate-700/50 bg-slate-800/30 px-4 py-2 text-xs text-slate-300 transition-colors hover:bg-slate-800/50 hover:text-slate-100"
              >
                <ChevronUp className="h-3.5 w-3.5" />
                Show {hiddenCount} earlier {hiddenCount === 1 ? 'task' : 'tasks'}
              </button>
            )}
            {/* Scrollable task list */}
            <div ref={todoListRef} className="max-h-[60vh] overflow-y-auto">
              {/* Task cards */}
              <div className="space-y-3 p-4">
                {visibleTodos.map(item => {
                  const thumbnailUrl = item.proof ? getProofThumbnailUrl(item.proof) : null;
                  return (
                    <div
                      key={item.id}
                      className={`rounded-lg border transition-colors ${
                        item.status === 'completed'
                          ? 'border-emerald-500/30 bg-emerald-500/5'
                          : item.status === 'cancelled'
                            ? 'border-rose-500/30 bg-rose-500/5'
                            : item.status === 'in_progress' || item.status === 'processing'
                              ? 'border-sky-500/30 bg-sky-500/5'
                              : 'border-slate-700/50 bg-slate-800/30'
                      }`}
                    >
                      {/* Task header */}
                      <div className="flex items-start gap-3 p-3">
                        <div className="flex-shrink-0 pt-0.5">{renderStatusIcon(item.status)}</div>
                        <div className="flex-1 min-w-0">
                          <p
                            className={`text-sm leading-relaxed break-words ${
                              item.status === 'completed' || item.status === 'cancelled'
                                ? 'text-slate-300/80'
                                : 'text-slate-100'
                            }`}
                          >
                            {item.content}
                          </p>
                          {item.status === 'cancelled' &&
                            (item.cancelledReason || item.reasonNotPossible) && (
                              <p className="mt-1.5 text-xs text-rose-300/80 italic">
                                Reason: {item.cancelledReason || item.reasonNotPossible}
                              </p>
                            )}
                          <div className="mt-2 flex items-center gap-3 text-[11px]">
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 font-medium ${
                                item.status === 'completed'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : item.status === 'cancelled'
                                    ? 'bg-rose-500/20 text-rose-300'
                                    : item.status === 'in_progress' || item.status === 'processing'
                                      ? 'bg-sky-500/20 text-sky-300'
                                      : 'bg-slate-500/20 text-slate-300'
                              }`}
                            >
                              {getStatusLabel(item.status, item)}
                            </span>
                            {item.createdAt && (
                              <span className="text-slate-400/70 font-mono">
                                {formatTimestamp(item.createdAt)}
                              </span>
                            )}
                          </div>
                        </div>
                        {onCancelTodo &&
                          item.status !== 'completed' &&
                          item.status !== 'cancelled' && (
                            <button
                              type="button"
                              onClick={() => onCancelTodo(item.id)}
                              className="flex-shrink-0 rounded-full p-1.5 text-slate-400/60 transition-colors hover:bg-rose-500/20 hover:text-rose-300"
                              aria-label="Cancel task"
                              title="Cancel task"
                            >
                              <X size={14} />
                            </button>
                          )}
                      </div>
                      {/* Proof preview using ToolLiveStreamPreview */}
                      {item.status === 'completed' && item.proof && (
                        <button
                          type="button"
                          onClick={() => onViewProof?.(item.proof!)}
                          className="group block w-full border-t border-slate-700/40 transition-colors hover:bg-slate-800/30"
                        >
                          <ToolLiveStreamPreview
                            title="Proof"
                            frameSrc={thumbnailUrl}
                            streamLabel={item.proof.displayName || item.proof.toolName}
                            emptyLabel={null}
                            headerVariant="compact"
                            maxHeight="120px"
                            footer={
                              <div className="flex items-center justify-between text-slate-400 group-hover:text-slate-200 transition-colors">
                                <span>Click to view details</span>
                                <ExternalLink className="h-3.5 w-3.5" />
                              </div>
                            }
                          />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            {/* Summary footer */}
            <div className="border-t border-slate-700/50 bg-slate-800/30 px-4 py-2.5 text-xs text-slate-400">
              {(() => {
                const total = queuedMessages!.length;
                const completed = queuedMessages!.filter(i => i.status === 'completed').length;
                const cancelled = queuedMessages!.filter(i => i.status === 'cancelled').length;
                const pending = queuedMessages!.filter(i => i.status === 'pending').length;
                const inProgress = queuedMessages!.filter(
                  i => i.status === 'in_progress' || i.status === 'processing'
                ).length;
                const resolved = completed + cancelled;
                return (
                  <span>
                    {total} total • {resolved} resolved ({completed} done, {cancelled} cancelled) •{' '}
                    {pending + inProgress} remaining
                  </span>
                );
              })()}
            </div>
          </div>
        ) : (
          <div className="mt-6 rounded-xl border border-slate-700/60 bg-slate-900/80 px-4 py-6 text-center text-sm text-slate-300/80">
            No tasks yet. The agent will add tasks here as it works through your request.
          </div>
        )}
      </Dialog>
    </div>
  );
});
