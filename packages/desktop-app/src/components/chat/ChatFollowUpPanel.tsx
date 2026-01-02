import { type TypedTFunction, useTypedTranslation } from '@/i18n';

import {
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type {
  LiveStream,
  Provider,
  SessionTodoItem,
  SessionTodoProof,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  CheckCircle2,
  Circle,
  CircleDot,
  ExternalLink,
  ListChecks,
  Loader2,
  Monitor,
  Paperclip,
  Plus,
  Send,
  Upload,
  X,
  XCircle,
} from 'lucide-react';

import { useLiveStreamStore } from '../../stores/liveStreamStore';
import { Dialog } from '../Dialog';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from './FormattedToolRequestAndResponse';
import { PastedContentInput } from './PastedContentInput';
import { VoiceWaveButton } from './VoiceWaveButton';

interface ProviderOption {
  value: Provider;
  label: string;
}

// Helper functions moved outside component for stability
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

const renderStatusIcon = (status: SessionTodoItem['status']): ReactNode => {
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

const getStatusLabel = (
  status: SessionTodoItem['status'],
  t: TypedTFunction,
  item?: SessionTodoItem
) => {
  switch (status) {
    case 'completed':
      return t('chat.todoStatus.done');
    case 'cancelled': {
      const cancelledType = item?.cancelledType;
      if (cancelledType === 'not_possible') return t('chat.todoStatus.notPossible');
      if (cancelledType === 'no_longer_needed') return t('chat.todoStatus.noLongerNeeded');
      if (cancelledType === 'user_cancelled') return t('chat.todoStatus.cancelled');
      if (cancelledType === 'blocked') return t('chat.todoStatus.blocked');
      if (cancelledType === 'error') return t('chat.todoStatus.error');
      return t('chat.todoStatus.cancelled');
    }
    case 'in_progress':
      return t('chat.todoStatus.inProgress');
    case 'processing':
      return t('chat.todoStatus.processing');
    case 'pending':
    default:
      return t('chat.todoStatus.pending');
  }
};

// Memoized TodoItem component for better performance
interface TodoItemProps {
  item: SessionTodoItem;
  proofStream: LiveStream | null;
  proofTimestamp: number | undefined;
  proofExecution: ToolExecutionRecord | null;
  onViewProof?: (proof: SessionTodoProof) => void;
  onViewToolExecution?: (executionId: string) => void;
  onCancelTodo?: (todoId: string) => void | Promise<void>;
  onViewStream?: (streamId: string, frameTimestamp?: number | null) => void;
}

const TodoItemCard = memo(function TodoItemCard({
  item,
  proofStream,
  proofTimestamp,
  proofExecution,
  onViewProof,
  onViewToolExecution,
  onCancelTodo,
  onViewStream,
}: TodoItemProps) {
  const { t } = useTypedTranslation();
  const hasFormattedProof = proofExecution ? hasFormattedView(proofExecution) : false;
  const streamId = proofStream?.streamId ?? null;

  return (
    <div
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
      <div
        className={`${
          item.status === 'completed' && item.proof
            ? 'flex flex-col md:flex-row md:items-stretch'
            : ''
        }`}
      >
        <div
          className={`flex items-start gap-3 p-3 ${
            item.status === 'completed' && item.proof ? 'md:flex-1 md:min-w-0' : ''
          }`}
        >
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
            {item.status === 'cancelled' && (item.cancelledReason || item.reasonNotPossible) && (
              <p className="mt-1.5 text-xs text-rose-300/80 italic">
                {t('chat.reason')} {item.cancelledReason || item.reasonNotPossible}
              </p>
            )}
            <div className="mt-2 flex items-center gap-3 text-[11px]">
              {item.status === 'completed' && item.proof && onViewToolExecution ? (
                <button
                  type="button"
                  onClick={() => onViewToolExecution(item.proof!.id)}
                  className="inline-flex items-center rounded-full px-2 py-0.5 font-medium bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 transition-colors cursor-pointer"
                  title={t('chat.viewToolDetails')}
                >
                  {getStatusLabel(item.status, t, item)}
                </button>
              ) : (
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
                  {getStatusLabel(item.status, t, item)}
                </span>
              )}
              {item.createdAt && (
                <span className="text-slate-400/70 font-mono">
                  {formatTimestamp(item.createdAt)}
                </span>
              )}
            </div>
          </div>
          {onCancelTodo && item.status !== 'completed' && item.status !== 'cancelled' && (
            <button
              type="button"
              onClick={() => onCancelTodo(item.id)}
              className="flex-shrink-0 rounded-full p-1.5 text-slate-400/60 transition-colors hover:bg-rose-500/20 hover:text-rose-300"
              aria-label={t('chat.cancelTask')}
              title={t('chat.cancelTask')}
            >
              <X size={14} />
            </button>
          )}
        </div>
        {item.status === 'completed' && item.proof && proofExecution && (
          <div className="w-full md:flex-1 md:min-w-[280px] border-t md:border-t-0 md:border-l border-slate-700/40 overflow-hidden">
            <div
              role="button"
              tabIndex={0}
              onClick={() => onViewProof?.(item.proof!)}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') onViewProof?.(item.proof!);
              }}
              className="cursor-pointer p-3"
            >
              {hasFormattedProof ? (
                <FormattedToolRequestAndResponse execution={proofExecution} showResponse={true} />
              ) : (
                <div className="text-xs text-slate-400 text-center py-2">
                  {item.proof.displayName || item.proof.toolName}
                </div>
              )}
            </div>
            {streamId && onViewStream && (
              <div className="px-3 pb-2">
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation();
                    onViewStream(streamId, proofTimestamp);
                  }}
                  className="flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300 transition-colors"
                >
                  <ExternalLink size={12} />
                  {t('chat.viewLiveStream')}
                </button>
              </div>
            )}
          </div>
        )}
        {item.status === 'completed' && item.proof && !proofExecution && (
          <div
            role="button"
            tabIndex={0}
            onClick={() => onViewProof?.(item.proof!)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') onViewProof?.(item.proof!);
            }}
            className="flex items-center justify-center w-full md:flex-1 md:min-w-[280px] border-t md:border-t-0 md:border-l border-slate-700/40 bg-slate-800/30 cursor-pointer hover:bg-slate-700/30 p-4"
          >
            <span className="text-xs text-slate-400">
              {item.proof.displayName || item.proof.toolName}
            </span>
          </div>
        )}
      </div>
    </div>
  );
});

type RecordingState = 'idle' | 'starting' | 'connecting' | 'recording' | 'processing' | 'error';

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
  audioLevel?: number;
  /** Whether avatar mode is active - keeps voice button red even when mic is muted */
  isAvatarMode?: boolean;
  onSendClick: () => void;
  followUpDisabled: boolean;
  followUpHelperText?: string;
  layout?: 'default' | 'inline';
  suggestedFollowUps?: string[];
  onSuggestionClick?: (value: string) => void;
  onQueueClick?: () => void | Promise<void>;
  /** Callback when user clicks the + button to enqueue current message */
  onEnqueueClick?: () => void | Promise<void>;
  /** Callback when user clicks send during active session to queue pending message */
  onQueuePendingMessage?: () => void | Promise<void>;
  queueDisabled?: boolean;
  queueing?: boolean;
  queuedMessages?: SessionTodoItem[];
  queuedPendingCount?: number;
  /** Whether the session is currently active/running */
  isSessionActive?: boolean;
  /** Callback when user clicks on a proof to view tool execution details */
  onViewProof?: (proof: SessionTodoProof) => void;
  /** Callback when user clicks Done pill to view tool execution dialog */
  onViewToolExecution?: (executionId: string) => void;
  /** Callback when user clicks to cancel a todo item */
  onCancelTodo?: (todoId: string) => void | Promise<void>;
  /** Tool executions for the current session - used to look up proof streams */
  toolExecutions?: ToolExecutionRecord[];
  /** Live streams for the current session - used to display proof with LiveStreamWindow */
  liveStreams?: LiveStream[];
  /** Function to resolve a stream by ID from the store (preferred over liveStreams for freshest data) */
  resolveStreamById?: (streamId: string) => LiveStream | null;
  /** Session ID for subscribing to live stream updates */
  sessionId?: string | null;
  /** External trigger to force open the todo dialog */
  queueDialogSignal?: number;
  /** Callback when "View live stream" is clicked - receives streamId and optional frameTimestamp */
  onViewStream?: (streamId: string, frameTimestamp?: number | null) => void;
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
  audioLevel = 0,
  isAvatarMode = false,
  onSendClick,
  followUpDisabled,
  followUpHelperText,
  layout,
  suggestedFollowUps,
  onSuggestionClick,
  onQueueClick,
  onEnqueueClick,
  onQueuePendingMessage,
  queueDisabled,
  queueing = false,
  queuedMessages,
  queuedPendingCount = 0,
  isSessionActive = false,
  onViewProof,
  onViewToolExecution,
  onCancelTodo,
  toolExecutions = [],
  liveStreams = [],
  resolveStreamById,
  sessionId,
  queueDialogSignal,
  onViewStream,
}: ChatFollowUpPanelProps) {
  const { t } = useTypedTranslation();
  // Subscribe to live stream store for real-time updates during active sessions
  const storeStreams = useLiveStreamStore(state => (sessionId ? state.streams[sessionId] : null));

  const [queueDialogOpen, setQueueDialogOpen] = useState(false);
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(10);
  const attachmentMenuRef = useRef<HTMLDivElement>(null);
  const todoListRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const hasAttachment = Boolean(attachedInput);
  const externalQueueSignalRef = useRef<number | null>(null);

  // Lazy loading batch size
  const LAZY_BATCH_SIZE = 10;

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

  // Reset visible count when dialog closes
  useEffect(() => {
    if (!queueDialogOpen) {
      setVisibleCount(LAZY_BATCH_SIZE);
    }
  }, [queueDialogOpen, LAZY_BATCH_SIZE]);

  useEffect(() => {
    if (typeof queueDialogSignal !== 'number') {
      return;
    }
    if (externalQueueSignalRef.current === null) {
      externalQueueSignalRef.current = queueDialogSignal;
      return;
    }
    if (queueDialogSignal !== externalQueueSignalRef.current) {
      externalQueueSignalRef.current = queueDialogSignal;
      setQueueDialogOpen(true);
    }
  }, [queueDialogSignal]);

  // IntersectionObserver for lazy loading more items when scrolling up
  useEffect(() => {
    if (!queueDialogOpen || !loadMoreRef.current) return;

    const observer = new IntersectionObserver(
      entries => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount(prev => Math.min(prev + LAZY_BATCH_SIZE, queuedMessages?.length ?? 0));
        }
      },
      { threshold: 0.1, root: todoListRef.current }
    );

    observer.observe(loadMoreRef.current);
    return () => observer.disconnect();
  }, [queueDialogOpen, queuedMessages?.length, LAZY_BATCH_SIZE]);

  // Get visible todos - show last N items (lazy loaded as user scrolls up)
  const visibleTodos = useMemo(() => {
    if (!queuedMessages || queuedMessages.length === 0) return [];
    // Show the last visibleCount items
    const startIndex = Math.max(0, queuedMessages.length - visibleCount);
    return queuedMessages.slice(startIndex);
  }, [queuedMessages, visibleCount]);

  const hasMoreToLoad = (queuedMessages?.length ?? 0) > visibleCount;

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
    'flex-1 bg-slate-700/40 border border-slate-500/50 rounded-xl text-sm text-slate-50 placeholder-slate-200/80 focus:outline-none focus:border-sky-400/70 focus:ring-2 focus:ring-sky-500/30 resize-none shadow-inner transition-colors pointer-events-auto';
  // Single-line by default, expand as user types (messenger-style)
  const hasContent = followUpMessage.trim().length > 0;
  const textareaSizeClasses = hasContent
    ? 'min-h-[2rem] max-h-[6rem] px-3 py-1.5 overflow-y-auto'
    : 'h-8 px-3 py-1.5 overflow-hidden';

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

  // Note: formatTimestamp, renderStatusIcon, getStatusLabel moved outside component

  /** Find live stream for a proof based on the tool execution's windowId */
  const getProofStream = useCallback(
    (proof: SessionTodoProof): LiveStream | null => {
      // Try to get the stream from multiple sources (freshest first)
      const resolveStream = (streamId: string): LiveStream | null => {
        // 1. Check store subscription (real-time updates during active session)
        if (storeStreams) {
          const fromStore = storeStreams[streamId];
          if (fromStore) return fromStore;
        }
        // 2. Try resolveStreamById callback
        if (resolveStreamById) {
          const fromResolver = resolveStreamById(streamId);
          if (fromResolver) return fromResolver;
        }
        // 3. Fall back to liveStreams prop
        return liveStreams.find(s => s.streamId === streamId) ?? null;
      };

      const resolveByWindowId = (windowId?: string): LiveStream | null => {
        if (!windowId) {
          return null;
        }
        const trimmedWindowId = windowId.trim();
        if (!trimmedWindowId) {
          return null;
        }

        // Look for a stream whose windowId matches (helps when streamId !== windowId)
        if (storeStreams) {
          const match = Object.values(storeStreams).find(
            stream => stream?.windowId === trimmedWindowId
          );
          if (match) {
            return match;
          }
        }

        if (resolveStreamById) {
          const viaResolver = resolveStreamById(trimmedWindowId);
          if (viaResolver?.windowId === trimmedWindowId) {
            return viaResolver;
          }
        }

        return liveStreams.find(stream => stream.windowId === trimmedWindowId) ?? null;
      };

      // 1. Try proof.streamId (set when AI passes windowId to mark_todo_done)
      if (proof.streamId) {
        const stream = resolveStream(proof.streamId);
        if (stream) return stream;
        const windowMatch = resolveByWindowId(proof.streamId);
        if (windowMatch) return windowMatch;
      }

      // 2. Try looking up the tool execution from props to get windowId
      const execution = toolExecutions.find(e => e.id === proof.id);
      if (execution) {
        const meta = (execution as Record<string, unknown>)._meta as
          | Record<string, unknown>
          | undefined;
        const windowId = meta?.windowId as string | undefined;
        if (windowId) {
          const stream = resolveStream(windowId);
          if (stream) return stream;
          const windowMatch = resolveByWindowId(windowId);
          if (windowMatch) return windowMatch;
        }
      }

      // 3. Fallback: search all streams in the store for one with matching execution ID
      // This handles the case where toolExecutions prop isn't updated yet but streams are
      if (storeStreams) {
        for (const stream of Object.values(storeStreams)) {
          if (!stream) continue;
          // Check annotations array for matching execution ID
          // Annotations are stored as an array: [{ executionId, toolReason, ... }, ...]
          const annotationsArray = stream.annotations as Array<Record<string, unknown>> | undefined;
          if (Array.isArray(annotationsArray)) {
            if (annotationsArray.some(a => a.executionId === proof.id)) {
              return stream;
            }
          }
        }
      }

      return null;
    },
    [storeStreams, resolveStreamById, liveStreams, toolExecutions]
  );

  /** Get the timestamp of a tool execution for frame correlation */
  const getProofTimestamp = useCallback(
    (proof: SessionTodoProof): number | undefined => {
      const execution = toolExecutions.find(e => e.id === proof.id);
      if (!execution?.timestamp) return undefined;
      return execution.timestamp instanceof Date
        ? execution.timestamp.getTime()
        : typeof execution.timestamp === 'number'
          ? execution.timestamp
          : undefined;
    },
    [toolExecutions]
  );

  // Pre-compute proof streams for visible todos to avoid recalculating in render
  const proofStreamsMap = useMemo(() => {
    const map = new Map<string, LiveStream | null>();
    for (const item of visibleTodos) {
      if (item.proof) {
        map.set(item.id, getProofStream(item.proof));
      }
    }
    return map;
  }, [visibleTodos, getProofStream]);

  // Pre-compute proof executions for visible todos
  const proofExecutionsMap = useMemo(() => {
    const map = new Map<string, ToolExecutionRecord | null>();
    for (const item of visibleTodos) {
      if (item.proof) {
        const execution = toolExecutions.find(e => e.id === item.proof!.id) ?? null;
        map.set(item.id, execution);
      }
    }
    return map;
  }, [visibleTodos, toolExecutions]);

  // Memoize summary statistics
  const todoSummary = useMemo(() => {
    if (!queuedMessages || queuedMessages.length === 0) {
      return { total: 0, completed: 0, cancelled: 0, pending: 0, inProgress: 0, resolved: 0 };
    }
    const total = queuedMessages.length;
    const completed = queuedMessages.filter(i => i.status === 'completed').length;
    const cancelled = queuedMessages.filter(i => i.status === 'cancelled').length;
    const pending = queuedMessages.filter(i => i.status === 'pending').length;
    const inProgress = queuedMessages.filter(
      i => i.status === 'in_progress' || i.status === 'processing'
    ).length;
    return { total, completed, cancelled, pending, inProgress, resolved: completed + cancelled };
  }, [queuedMessages]);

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

  const isInlineLayout = layout === 'inline';

  return (
    <div className={`flex-shrink-0 ${isInlineLayout ? 'space-y-1 pb-2' : 'space-y-4'}`}>
      {onProviderChange && currentProvider && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-slate-300 uppercase tracking-wide">
            {t('chat.provider')}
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

      <div className={isInlineLayout ? 'space-y-1' : 'space-y-2'}>
        {renderSuggestionChips()}
        {showUnsafeWarning && (
          <div className="px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg">
            <p className="text-xs text-amber-200/90">
              {t('chat.confirmDataWarning', {
                provider:
                  currentProvider === 'claude'
                    ? 'Anthropic'
                    : currentProvider === 'gemini'
                      ? 'Google'
                      : 'OpenAI',
              })}
            </p>
          </div>
        )}
        {/* Messenger-style input bar with buttons alongside */}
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
              {attachmentMenuOpen && onSelectAppClick && (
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
              onClick={onMicrophoneClick}
              // Only disable if sending/streaming AND not already recording
              // This allows continuous listening during LLM responses
              disabled={(isSending || isStreaming) && recordingState === 'idle'}
              recordingState={recordingState}
              audioLevel={audioLevel}
              size={32}
              isAvatarMode={isAvatarMode}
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
            ref={fileInputRef}
            type="file"
            onChange={onFileSelect}
            className="hidden"
            accept="*/*"
          />

          {/* Right buttons */}
          <div className="flex items-center gap-1">
            {/* + button to enqueue message (only when session is active) */}
            {isSessionActive && onEnqueueClick && (
              <button
                onClick={onEnqueueClick}
                disabled={queueDisabled || !followUpMessage?.trim()}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-sky-400/60 bg-sky-500/20 text-sky-300 transition-all hover:bg-sky-500/30 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-60"
                type="button"
                aria-label={t('chat.addToQueue')}
                title={t('chat.addMessageToQueue')}
              >
                <Plus size={14} />
              </button>
            )}
            {/* Todo list button (always visible) */}
            <button
              onClick={onQueueClick ? handleQueueButton : undefined}
              disabled={queueing || !onQueueClick}
              className={`relative inline-flex h-8 w-8 items-center justify-center rounded-full border transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
                queuedPendingCount > 0
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-300 animate-pulse shadow-[0_0_20px_rgba(56,189,248,0.4)]'
                  : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:bg-slate-700/80 hover:text-white'
              }`}
              type="button"
              aria-label={t('chat.viewChecklist')}
              title={t('chat.viewChecklist')}
            >
              {queueing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ListChecks size={14} />
              )}
              {queuedPendingCount > 0 ? (
                <span className="absolute -right-1 -top-1 inline-flex min-h-[16px] min-w-[16px] items-center justify-center rounded-full bg-sky-400 px-0.5 text-[10px] font-semibold text-slate-900 shadow-[0_0_8px_rgba(56,189,248,0.45)]">
                  {queuedPendingCount}
                </span>
              ) : null}
            </button>
            {/* Stop button or Send button */}
            {onAbort ? (
              <>
                {/* Show send button to queue message when user types during active session */}
                {isSessionActive && followUpMessage?.trim() && onQueuePendingMessage && (
                  <button
                    onClick={onQueuePendingMessage}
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
            {onAttachmentRemove ? (
              <button
                onClick={onAttachmentRemove}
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
      <Dialog
        isOpen={queueDialogOpen}
        onClose={() => setQueueDialogOpen(false)}
        title={t('chat.sessionTodoList')}
        maxWidth="3xl"
        zIndex={100002}
      >
        <p className="text-sm text-slate-200/80">{t('chat.todoListDescription')}</p>
        {hasQueuedMessages ? (
          <div className="mt-4 overflow-hidden rounded-xl border border-slate-700/70 bg-slate-900/60">
            {/* Scrollable task list */}
            <div ref={todoListRef} className="max-h-[60vh] overflow-y-auto">
              {/* Sentinel for lazy loading more items when scrolling up */}
              {hasMoreToLoad && (
                <div ref={loadMoreRef} className="flex items-center justify-center py-2">
                  <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
                </div>
              )}
              {/* Task cards - using memoized TodoItemCard component */}
              <div className="space-y-3 p-4">
                {visibleTodos.map(item => (
                  <TodoItemCard
                    key={item.id}
                    item={item}
                    proofStream={proofStreamsMap.get(item.id) ?? null}
                    proofTimestamp={item.proof ? getProofTimestamp(item.proof) : undefined}
                    proofExecution={proofExecutionsMap.get(item.id) ?? null}
                    onViewProof={onViewProof}
                    onViewToolExecution={onViewToolExecution}
                    onCancelTodo={onCancelTodo}
                    onViewStream={onViewStream}
                  />
                ))}
              </div>
            </div>
            {/* Summary footer - uses memoized todoSummary */}
            <div className="border-t border-slate-700/50 bg-slate-800/30 px-4 py-2.5 text-xs text-slate-400">
              <span>
                {t('chat.todoSummary', {
                  total: todoSummary.total,
                  resolved: todoSummary.resolved,
                  completed: todoSummary.completed,
                  cancelled: todoSummary.cancelled,
                  remaining: todoSummary.pending + todoSummary.inProgress,
                })}
              </span>
            </div>
          </div>
        ) : (
          <div className="mt-6 rounded-xl border border-slate-700/60 bg-slate-900/80 px-4 py-6 text-center text-sm text-slate-300/80">
            {t('chat.noTasksYet')}
          </div>
        )}
      </Dialog>
    </div>
  );
});
