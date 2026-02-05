/**
 * TodoListDialog Component
 *
 * Extracted from ChatInputPanel to reduce prop count.
 * Displays the session todo list in a dialog.
 */
import { type TypedTFunction, useTypedTranslation } from '@/i18n';

import {
  type ReactNode,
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
  SessionTodoItem,
  SessionTodoProof,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  Check,
  CheckCircle2,
  Circle,
  CircleDot,
  ExternalLink,
  Loader2,
  Plus,
  X,
  XCircle,
} from 'lucide-react';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { Dialog } from '../../Dialog';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from '../FormattedToolRequestAndResponse';

// Helper functions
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
      return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />;
    case 'cancelled':
      return <XCircle className="h-3.5 w-3.5 text-rose-400" />;
    case 'in_progress':
    case 'processing':
      return <CircleDot className="h-3.5 w-3.5 text-sky-400 animate-pulse" />;
    case 'pending':
    default:
      return <Circle className="h-3.5 w-3.5 text-slate-400" />;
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
  onMarkTodoDone?: (todoId: string) => void | Promise<void>;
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
  onMarkTodoDone,
  onViewStream,
}: TodoItemProps) {
  const { t } = useTypedTranslation();
  const hasFormattedProof = proofExecution ? hasFormattedView(proofExecution) : false;
  const streamId = proofStream?.streamId ?? null;

  return (
    <div
      className={`rounded-md border transition-colors ${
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
          className={`flex items-start gap-2 p-2.5 ${
            item.status === 'completed' && item.proof ? 'md:flex-1 md:min-w-0' : ''
          }`}
        >
          <div className="flex-shrink-0 pt-0.5">{renderStatusIcon(item.status)}</div>
          <div className="flex-1 min-w-0">
            <p
              className={`text-xs leading-snug break-words ${
                item.status === 'completed' || item.status === 'cancelled'
                  ? 'text-slate-300/80'
                  : 'text-slate-100'
              }`}
            >
              {item.content}
            </p>
            {item.status === 'cancelled' && (item.cancelledReason || item.reasonNotPossible) && (
              <p className="mt-1 text-[11px] text-rose-300/80 italic">
                {t('chat.reason')} {item.cancelledReason || item.reasonNotPossible}
              </p>
            )}
            <div className="mt-1.5 flex items-center gap-2 text-[10px]">
              {item.status === 'completed' && item.proof && onViewToolExecution ? (
                <button
                  type="button"
                  onClick={() => onViewToolExecution(item.proof!.id)}
                  className="inline-flex items-center rounded-full px-1.5 py-0.5 font-medium bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 transition-colors cursor-pointer"
                  title={t('chat.viewToolDetails')}
                >
                  {getStatusLabel(item.status, t, item)}
                </button>
              ) : (
                <span
                  className={`inline-flex items-center rounded-full px-1.5 py-0.5 font-medium ${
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
          {item.status !== 'completed' && item.status !== 'cancelled' && (
            <div className="flex items-center gap-0.5 flex-shrink-0">
              {onMarkTodoDone && (
                <button
                  type="button"
                  onClick={() => onMarkTodoDone(item.id)}
                  className="rounded-full p-1 text-slate-400/60 transition-colors hover:bg-emerald-500/20 hover:text-emerald-300"
                  aria-label={t('chat.markTodoDone')}
                  title={t('chat.markTodoDone')}
                >
                  <Check size={12} />
                </button>
              )}
              {onCancelTodo && (
                <button
                  type="button"
                  onClick={() => onCancelTodo(item.id)}
                  className="rounded-full p-1 text-slate-400/60 transition-colors hover:bg-rose-500/20 hover:text-rose-300"
                  aria-label={t('chat.cancelTask')}
                  title={t('chat.cancelTask')}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          )}
        </div>
        {item.status === 'completed' && item.proof && proofExecution && (
          <div className="w-full md:flex-1 md:min-w-[240px] border-t md:border-t-0 md:border-l border-slate-700/40 overflow-hidden">
            <div
              role="button"
              tabIndex={0}
              onClick={() => onViewProof?.(item.proof!)}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') onViewProof?.(item.proof!);
              }}
              className="cursor-pointer p-2.5"
            >
              {hasFormattedProof ? (
                <FormattedToolRequestAndResponse execution={proofExecution} showResponse={true} />
              ) : (
                <div className="text-[11px] text-slate-400 text-center py-2">
                  {item.proof.displayName || item.proof.toolName}
                </div>
              )}
            </div>
            {streamId && onViewStream && (
              <div className="px-2.5 pb-2">
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation();
                    onViewStream(streamId, proofTimestamp);
                  }}
                  className="flex items-center gap-1.5 text-[11px] text-sky-400 hover:text-sky-300 transition-colors"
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
            className="flex items-center justify-center w-full md:flex-1 md:min-w-[240px] border-t md:border-t-0 md:border-l border-slate-700/40 bg-slate-800/30 cursor-pointer hover:bg-slate-700/30 p-3"
          >
            <span className="text-[11px] text-slate-400">
              {item.proof.displayName || item.proof.toolName}
            </span>
          </div>
        )}
      </div>
    </div>
  );
});

export interface TodoListDialogProps {
  /** Whether the dialog is open */
  isOpen: boolean;
  /** Callback when dialog is closed */
  onClose: () => void;
  /** Session todo items */
  todos?: SessionTodoItem[];
  /** Tool executions for proof display */
  toolExecutions?: ToolExecutionRecord[];
  /** Live streams for proof display */
  liveStreams?: LiveStream[];
  /** Function to resolve a stream by ID */
  resolveStreamById?: (streamId: string) => LiveStream | null;
  /** Session ID for live stream subscription */
  sessionId?: string | null;
  /** Callback when user clicks Done pill to view tool execution */
  onViewToolExecution?: (executionId: string) => void;
  /** Callback when user clicks to cancel a todo */
  onCancelTodo?: (todoId: string) => void | Promise<void>;
  /** Callback when user clicks to mark a todo as done */
  onMarkTodoDone?: (todoId: string) => void | Promise<void>;
  /** Callback when "View live stream" is clicked */
  onViewStream?: (streamId: string, frameTimestamp?: number | null) => void;
  /** Callback when user adds a new todo item */
  onAddTodo?: (content: string) => void | Promise<void>;
}

export const TodoListDialog = memo(function TodoListDialog({
  isOpen,
  onClose,
  todos,
  toolExecutions = [],
  liveStreams = [],
  resolveStreamById,
  sessionId,
  onViewToolExecution,
  onCancelTodo,
  onMarkTodoDone,
  onViewStream,
  onAddTodo,
}: TodoListDialogProps) {
  const { t } = useTypedTranslation();

  // Subscribe to live stream store for real-time updates during active sessions
  const storeStreams = useLiveStreamStore(state => (sessionId ? state.streams[sessionId] : null));

  const [visibleCount, setVisibleCount] = useState(10);
  const [newTodoContent, setNewTodoContent] = useState('');
  const [isAddingTodo, setIsAddingTodo] = useState(false);
  const addTodoInputRef = useRef<HTMLInputElement>(null);
  const todoListRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  // Lazy loading batch size
  const LAZY_BATCH_SIZE = 10;

  // Scroll to bottom when dialog opens or todos change
  useLayoutEffect(() => {
    if (isOpen && todoListRef.current) {
      requestAnimationFrame(() => {
        todoListRef.current?.scrollTo({
          top: todoListRef.current.scrollHeight,
          behavior: 'smooth',
        });
      });
    }
  }, [isOpen, todos?.length]);

  // Reset visible count when dialog closes
  useEffect(() => {
    if (!isOpen) {
      setVisibleCount(LAZY_BATCH_SIZE);
    }
  }, [isOpen, LAZY_BATCH_SIZE]);

  // IntersectionObserver for lazy loading more items when scrolling up
  useEffect(() => {
    if (!isOpen || !loadMoreRef.current) return;

    const observer = new IntersectionObserver(
      entries => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount(prev => Math.min(prev + LAZY_BATCH_SIZE, todos?.length ?? 0));
        }
      },
      { threshold: 0.1, root: todoListRef.current }
    );

    observer.observe(loadMoreRef.current);
    return () => observer.disconnect();
  }, [isOpen, todos?.length, LAZY_BATCH_SIZE]);

  // Get visible todos - show last N items (lazy loaded as user scrolls up)
  const visibleTodos = useMemo(() => {
    if (!todos || todos.length === 0) return [];
    const startIndex = Math.max(0, todos.length - visibleCount);
    return todos.slice(startIndex);
  }, [todos, visibleCount]);

  const hasMoreToLoad = (todos?.length ?? 0) > visibleCount;
  const hasQueuedMessages = Array.isArray(todos) && todos.length > 0;

  /** Find live stream for a proof based on the tool execution's windowId */
  const getProofStream = useCallback(
    (proof: SessionTodoProof): LiveStream | null => {
      const resolveStream = (streamId: string): LiveStream | null => {
        if (storeStreams) {
          const fromStore = storeStreams[streamId];
          if (fromStore) return fromStore;
        }
        if (resolveStreamById) {
          const fromResolver = resolveStreamById(streamId);
          if (fromResolver) return fromResolver;
        }
        return liveStreams.find(s => s.streamId === streamId) ?? null;
      };

      const resolveByWindowId = (windowId?: string): LiveStream | null => {
        if (!windowId) return null;
        const trimmedWindowId = windowId.trim();
        if (!trimmedWindowId) return null;

        if (storeStreams) {
          const match = Object.values(storeStreams).find(
            stream => stream?.windowId === trimmedWindowId
          );
          if (match) return match;
        }

        if (resolveStreamById) {
          const viaResolver = resolveStreamById(trimmedWindowId);
          if (viaResolver?.windowId === trimmedWindowId) return viaResolver;
        }

        return liveStreams.find(stream => stream.windowId === trimmedWindowId) ?? null;
      };

      if (proof.streamId) {
        const stream = resolveStream(proof.streamId);
        if (stream) return stream;
        const windowMatch = resolveByWindowId(proof.streamId);
        if (windowMatch) return windowMatch;
      }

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

      if (storeStreams) {
        for (const stream of Object.values(storeStreams)) {
          if (!stream) continue;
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

  // Pre-compute proof streams for visible todos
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

  // Handle adding a new todo
  const handleAddTodo = useCallback(async () => {
    const content = newTodoContent.trim();
    if (!content || !onAddTodo) return;

    setIsAddingTodo(true);
    try {
      await onAddTodo(content);
      setNewTodoContent('');
      // Focus back on input for easy chaining
      addTodoInputRef.current?.focus();
    } finally {
      setIsAddingTodo(false);
    }
  }, [newTodoContent, onAddTodo]);

  // Handle Enter key in the add todo input
  const handleAddTodoKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void handleAddTodo();
      }
    },
    [handleAddTodo]
  );

  // Handle clicking on a proof to open the associated stream
  const handleViewProof = useCallback(
    (proof: SessionTodoProof) => {
      if (!onViewStream) return;

      const stream = getProofStream(proof);
      if (!stream) {
        console.warn('[TodoListDialog] No stream found for proof:', proof.id);
        return;
      }

      const timestamp = getProofTimestamp(proof);
      onViewStream(stream.streamId, timestamp ?? null);
    },
    [getProofStream, getProofTimestamp, onViewStream]
  );

  // Memoize summary statistics
  const todoSummary = useMemo(() => {
    if (!todos || todos.length === 0) {
      return { total: 0, completed: 0, cancelled: 0, pending: 0, inProgress: 0, resolved: 0 };
    }
    const total = todos.length;
    const completed = todos.filter(i => i.status === 'completed').length;
    const cancelled = todos.filter(i => i.status === 'cancelled').length;
    const pending = todos.filter(i => i.status === 'pending').length;
    const inProgress = todos.filter(
      i => i.status === 'in_progress' || i.status === 'processing'
    ).length;
    return { total, completed, cancelled, pending, inProgress, resolved: completed + cancelled };
  }, [todos]);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('chat.sessionTodoList')}
      maxWidth="xl"
      zIndex={100002}
      contentClassName="px-3 sm:px-4 py-2.5 sm:py-3 flex flex-col min-h-0 overflow-hidden"
    >
      <div className="flex flex-col flex-1 min-h-0">
        <p className="text-[11px] text-slate-200/80">{t('chat.todoListDescription')}</p>
        <div className="mt-3 flex-1 min-h-0">
          {hasQueuedMessages ? (
            <div className="h-full overflow-hidden rounded-md border border-slate-700/70 bg-slate-900/60 flex flex-col">
              <div ref={todoListRef} className="flex-1 min-h-0 overflow-y-auto">
                {hasMoreToLoad && (
                  <div ref={loadMoreRef} className="flex items-center justify-center py-1.5">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
                  </div>
                )}
                <div className="space-y-1.5 p-2.5">
                  {visibleTodos.map(item => (
                    <TodoItemCard
                      key={item.id}
                      item={item}
                      proofStream={proofStreamsMap.get(item.id) ?? null}
                      proofTimestamp={item.proof ? getProofTimestamp(item.proof) : undefined}
                      proofExecution={proofExecutionsMap.get(item.id) ?? null}
                      onViewProof={handleViewProof}
                      onViewToolExecution={onViewToolExecution}
                      onCancelTodo={onCancelTodo}
                      onMarkTodoDone={onMarkTodoDone}
                      onViewStream={onViewStream}
                    />
                  ))}
                </div>
              </div>
              <div className="border-t border-slate-700/50 bg-slate-800/30 px-2.5 py-1.5 text-[10px] text-slate-400">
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
            <div className="rounded-md border border-slate-700/60 bg-slate-900/80 px-3 py-3 text-center text-[11px] text-slate-300/80">
              {t('chat.noTasksYet')}
            </div>
          )}
        </div>
      </div>
      {/* Add Todo Input */}
      {onAddTodo && (
        <div className="mt-3 flex items-center gap-2 border-t border-slate-800/70 pt-3">
          <input
            ref={addTodoInputRef}
            type="text"
            value={newTodoContent}
            onChange={e => setNewTodoContent(e.target.value)}
            onKeyDown={handleAddTodoKeyDown}
            placeholder={t('chat.addTodoPlaceholder')}
            disabled={isAddingTodo}
            className="flex-1 rounded-md border border-slate-700/60 bg-slate-900/80 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none focus:ring-1 focus:ring-sky-500/30 disabled:opacity-50"
          />
          <button
            type="button"
            onClick={() => void handleAddTodo()}
            disabled={isAddingTodo || !newTodoContent.trim()}
            className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isAddingTodo ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t('chat.adding')}
              </>
            ) : (
              <>
                <Plus className="h-3.5 w-3.5" />
                {t('chat.addTodo')}
              </>
            )}
          </button>
        </div>
      )}
    </Dialog>
  );
});
