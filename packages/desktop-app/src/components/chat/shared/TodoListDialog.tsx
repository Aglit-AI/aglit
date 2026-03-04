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
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { Dialog } from '../../Dialog';
import { SecureImage } from '../../shared/SecureMedia';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from '../FormattedToolRequestAndResponse';

const TODOS_PER_PAGE = 12;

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

const asRecord = (value: unknown): Record<string, unknown> | undefined => {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
};

const pickFirstNonEmptyString = (...values: unknown[]): string | undefined => {
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
};

const extractFramePathFromRecord = (
  record: Record<string, unknown> | undefined
): string | undefined => {
  if (!record) {
    return undefined;
  }

  const latestFrame = asRecord(record.latestFrame);
  const afterFrame = asRecord(record.afterFrame);
  const frame = asRecord(record.frame);
  const screenshot = asRecord(record.screenshot);

  return pickFirstNonEmptyString(
    afterFrame?.path,
    afterFrame?.sessionAssetUri,
    latestFrame?.path,
    latestFrame?.sessionAssetUri,
    frame?.path,
    frame?.sessionAssetUri,
    screenshot?.screenshotPath,
    screenshot?.sessionAssetUri,
    record.framePath,
    record.latestFramePath,
    record.latestFrameHostPath,
    record.latestFrameLocalPath,
    record.screenshotPath,
    record.sessionAssetUri,
    record.path
  );
};

const extractFramePathFromExecution = (
  execution: ToolExecutionRecord | null
): string | undefined => {
  if (!execution) {
    return undefined;
  }
  const executionRecord = execution as ToolExecutionRecord & {
    _meta?: Record<string, unknown>;
    fullToolData?: Record<string, unknown>;
  };
  const result = asRecord(execution.result);
  const fullToolData = asRecord(executionRecord.fullToolData);
  const response = asRecord(fullToolData?.response);

  return (
    extractFramePathFromRecord(executionRecord._meta) ??
    extractFramePathFromRecord(asRecord(execution.metadata)) ??
    extractFramePathFromRecord(asRecord(response?._meta)) ??
    extractFramePathFromRecord(asRecord(response?.metadata)) ??
    extractFramePathFromRecord(asRecord(result?._meta)) ??
    extractFramePathFromRecord(asRecord(result?.metadata)) ??
    extractFramePathFromRecord(response) ??
    extractFramePathFromRecord(result)
  );
};

const resolveProofFrameSrc = (
  proof: SessionTodoProof | undefined,
  execution: ToolExecutionRecord | null
): string | undefined => {
  const framePath = pickFirstNonEmptyString(
    proof?.framePath,
    extractFramePathFromExecution(execution)
  );
  if (!framePath) {
    return undefined;
  }
  return resolveSessionAssetSrc([framePath]) ?? framePath;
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
  const proofFrameSrc = useMemo(
    () => resolveProofFrameSrc(item.proof, proofExecution),
    [item.proof, proofExecution]
  );
  const streamId = proofStream?.streamId ?? null;
  const proofActionRaw =
    proofExecution &&
    proofExecution.arguments &&
    typeof (proofExecution.arguments as Record<string, unknown>).action === 'string'
      ? ((proofExecution.arguments as Record<string, unknown>).action as string)
      : null;
  const proofAction = proofActionRaw ? proofActionRaw.replace(/_/g, ' ') : null;
  const proofLabel = item.proof?.displayName || item.proof?.toolName || 'Proof';
  const isManualUserCompletionProof =
    item.proof?.toolName === 'user_action' ||
    (typeof item.proof?.id === 'string' && item.proof.id.startsWith('user-completed-'));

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
        {item.status === 'completed' &&
          item.proof &&
          proofExecution &&
          !isManualUserCompletionProof && (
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
                <div className="mb-1.5 text-[10px] uppercase tracking-wide text-slate-400/90">
                  {proofAction ? `${proofLabel} • ${proofAction}` : proofLabel}
                </div>
                {proofFrameSrc ? (
                  <div className="rounded-md border border-slate-700/60 bg-slate-900/50 overflow-hidden">
                    <SecureImage
                      src={proofFrameSrc}
                      alt={`${proofLabel} screenshot proof`}
                      className="block w-full max-h-44 object-contain"
                      loading="lazy"
                    />
                  </div>
                ) : hasFormattedProof ? (
                  <FormattedToolRequestAndResponse
                    execution={proofExecution}
                    showResponse={false}
                    hideStreamPreview={true}
                  />
                ) : (
                  <div className="text-[11px] text-slate-400 text-center py-2">{proofLabel}</div>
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
        {item.status === 'completed' &&
          item.proof &&
          !proofExecution &&
          (isManualUserCompletionProof ? (
            <div className="flex items-center justify-center w-full md:flex-1 md:min-w-[240px] border-t md:border-t-0 md:border-l border-slate-700/40 bg-slate-800/20 p-3">
              <span className="text-[11px] text-slate-400">Manually completed by user</span>
            </div>
          ) : (
            <div
              role="button"
              tabIndex={0}
              onClick={() => onViewProof?.(item.proof!)}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') onViewProof?.(item.proof!);
              }}
              className="flex items-center justify-center w-full md:flex-1 md:min-w-[240px] border-t md:border-t-0 md:border-l border-slate-700/40 bg-slate-800/30 cursor-pointer hover:bg-slate-700/30 p-3"
            >
              {proofFrameSrc ? (
                <div className="w-full rounded-md border border-slate-700/60 bg-slate-900/50 overflow-hidden">
                  <SecureImage
                    src={proofFrameSrc}
                    alt={`${proofLabel} screenshot proof`}
                    className="block w-full max-h-44 object-contain"
                    loading="lazy"
                  />
                </div>
              ) : (
                <span className="text-[11px] text-slate-400">
                  {proofAction ? `${proofLabel} • ${proofAction}` : proofLabel}
                </span>
              )}
            </div>
          ))}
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

  const [newTodoContent, setNewTodoContent] = useState('');
  const [isAddingTodo, setIsAddingTodo] = useState(false);
  const [currentPage, setCurrentPage] = useState(0);
  const addTodoInputRef = useRef<HTMLInputElement>(null);
  const todoListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setCurrentPage(0);
  }, [isOpen]);

  useEffect(() => {
    const total = todos?.length ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / TODOS_PER_PAGE));
    setCurrentPage(prev => Math.min(prev, totalPages - 1));
  }, [todos?.length]);

  const pagination = useMemo(() => {
    const allTodos = todos ?? [];
    const total = allTodos.length;
    const totalPages = Math.max(1, Math.ceil(total / TODOS_PER_PAGE));
    const safePage = Math.min(Math.max(0, currentPage), totalPages - 1);
    const end = total - safePage * TODOS_PER_PAGE;
    const start = Math.max(0, end - TODOS_PER_PAGE);
    return {
      items: allTodos.slice(start, end),
      total,
      totalPages,
      page: safePage,
      start,
      end,
    };
  }, [todos, currentPage]);

  const visibleTodos = pagination.items;

  // Scroll to newest page bottom, older pages top.
  useLayoutEffect(() => {
    if (isOpen && todoListRef.current) {
      const node = todoListRef.current;
      requestAnimationFrame(() => {
        const targetTop = pagination.page === 0 ? node.scrollHeight : 0;
        node.scrollTo({
          top: targetTop,
          behavior: 'auto',
        });
      });
    }
  }, [isOpen, visibleTodos.length, pagination.page]);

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

  const canPageToOlder = pagination.page < pagination.totalPages - 1;
  const canPageToNewer = pagination.page > 0;

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('chat.sessionTodoList')}
      maxWidth="xl"
      zIndex={100002}
      contentScrollable={false}
      contentClassName="px-3 sm:px-4 py-2.5 sm:py-3 flex min-h-0 flex-col"
      footerClassName="border-t border-slate-800/70 bg-slate-950/90 px-3 sm:px-4 py-2.5 sm:py-3"
      footer={
        onAddTodo ? (
          <div className="flex items-center gap-2">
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
        ) : null
      }
    >
      <div className="flex min-h-0 flex-col">
        <p className="text-[11px] text-slate-200/80">{t('chat.todoListDescription')}</p>
        <div className="mt-3 min-h-0">
          {hasQueuedMessages ? (
            <div className="flex min-h-[220px] max-h-[60vh] flex-col overflow-hidden rounded-md border border-slate-700/70 bg-slate-900/60">
              <div ref={todoListRef} className="min-h-0 grow overflow-y-scroll overscroll-contain">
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
                <div className="flex items-center justify-between gap-2">
                  <span>
                    {t('chat.todoSummary', {
                      total: todoSummary.total,
                      resolved: todoSummary.resolved,
                      completed: todoSummary.completed,
                      cancelled: todoSummary.cancelled,
                      remaining: todoSummary.pending + todoSummary.inProgress,
                    })}
                  </span>
                  {pagination.totalPages > 1 && (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setCurrentPage(page => Math.min(page + 1, pagination.totalPages - 1))
                        }
                        disabled={!canPageToOlder}
                        className="rounded border border-slate-600/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition-colors hover:border-slate-500/70 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Older
                      </button>
                      <span className="text-[10px] text-slate-400">
                        {pagination.start + 1}-{pagination.end} / {pagination.total}
                      </span>
                      <button
                        type="button"
                        onClick={() => setCurrentPage(page => Math.max(page - 1, 0))}
                        disabled={!canPageToNewer}
                        className="rounded border border-slate-600/60 px-1.5 py-0.5 text-[10px] text-slate-300 transition-colors hover:border-slate-500/70 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Newer
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-md border border-slate-700/60 bg-slate-900/80 px-3 py-3 text-center text-[11px] text-slate-300/80">
              {t('chat.noTasksYet')}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
});
