/**
 * TodoListDialog Component
 *
 * Extracted from ChatInputPanel to reduce prop count.
 * Displays the session todo list in a dialog.
 */
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { ExpandableText } from '@/components/shared/ExpandableText';
import { OverlayLayerContext } from '@/components/overlayLayer';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { type TypedTFunction, useTypedTranslation } from '@/i18n';

import {
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';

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

import { resolveTodoProofImagePath } from '../text/completedTodoProofItems';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import {
  AnchoredDialog,
  anchoredDialogPrimaryButtonClassName,
} from '../../AnchoredDialog';
import { ExpandableSecureImage } from '../../shared/ExpandableSecureMedia';
import {
  FormattedToolRequestAndResponse,
  hasFormattedView,
} from '../FormattedToolRequestAndResponse';
import { ToolDetailDialog } from '../ToolDetailDialog';
import { TimelinePreviewViewport } from '../tool-previews/TimelinePreviewViewport';
import { TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX, updatePreviewOverflowMask } from '../tool-previews/TimelineToolPreviewContext';

const TODO_BATCH_SIZE = 12;
const EMPTY_TOOL_EXECUTIONS: ToolExecutionRecord[] = [];
const glassSurfaceClassName =
  'relative overflow-hidden rounded-[18px] border tool-preview-border tool-preview-surface shadow-[0_10px_30px_-24px_rgba(15,23,42,0.32)]';
const glassInsetClassName = 'rounded-[14px] border tool-preview-border tool-preview-raised shadow-sm';
const glassBadgeClassName =
  'inline-flex items-center rounded-full border tool-preview-border tool-preview-raised px-2 py-1 text-[10px] font-medium tool-preview-secondary';
const glassIconButtonClassName =
  'inline-flex h-7 w-7 items-center justify-center rounded-full border tool-preview-border tool-preview-surface tool-preview-secondary shadow-sm transition tool-preview-hover-text';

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
      return <CircleDot className="h-3.5 w-3.5 animate-pulse text-sky-500" />;
    case 'pending':
    default:
      return <Circle className="h-3.5 w-3.5 tool-preview-secondary" />;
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
  execution: ToolExecutionRecord | null,
  stream: LiveStream | null
): string | undefined => {
  const framePath = pickFirstNonEmptyString(
    proof?.framePath,
    proof?.sourceFramePath,
    resolveTodoProofImagePath(execution, stream ? [stream] : []),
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
  proofExecution: ToolExecutionRecord | null;
  onViewProof?: (proof: SessionTodoProof) => void;
  onViewToolExecution: (executionId: string) => void;
  onCancelTodo?: (todoId: string) => void | Promise<void>;
  onMarkTodoDone?: (todoId: string) => void | Promise<void>;
}

const TodoItemCard = memo(function TodoItemCard({
  item,
  proofStream,
  proofExecution,
  onViewProof,
  onViewToolExecution,
  onCancelTodo,
  onMarkTodoDone,
}: TodoItemProps) {
  const { t } = useTypedTranslation();
  const [updating, setUpdating] = useState(false);
  const updatePending = useRef(false);
  const updateTodo = async (action: (id: string) => void | Promise<void>) => {
    if (updatePending.current) return;
    updatePending.current = true;
    setUpdating(true);
    try {
      await action(item.id);
    } finally {
      updatePending.current = false;
      setUpdating(false);
    }
  };
  const hasFormattedProof = proofExecution ? hasFormattedView(proofExecution) : false;
  const proofFrameSrc = useMemo(
    () => resolveProofFrameSrc(item.proof, proofExecution, proofStream),
    [item.proof, proofExecution, proofStream]
  );
  const proofViewportRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = proofViewportRef.current;
    if (!viewport) return;
    const updateMask = () => updatePreviewOverflowMask(viewport);
    updateMask();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateMask);
    resize?.observe(viewport);
    viewport.addEventListener('load', updateMask, true);
    return () => {
      resize?.disconnect();
      viewport.removeEventListener('load', updateMask, true);
    };
  }, [item.status, proofFrameSrc]);
  const canExpandProofStream = Boolean(proofStream && item.proof && onViewProof);
  const streamId = proofStream?.streamId ?? null;
  const proofActionRaw =
    proofExecution &&
    proofExecution.arguments &&
    typeof (proofExecution.arguments as Record<string, unknown>).action === 'string'
      ? ((proofExecution.arguments as Record<string, unknown>).action as string)
      : null;
  const proofAction = proofActionRaw ? proofActionRaw.replace(/_/g, ' ') : null;
  const proofLabel = proofExecution?.presentation?.displayName || proofExecution?.metadata?.displayName || item.proof?.displayName || 'Proof';
  const isManualUserCompletionProof =
    item.proof?.toolName === 'user_action' ||
    (typeof item.proof?.id === 'string' && item.proof.id.startsWith('user-completed-'));
  const manualCompletionFallback = isManualUserCompletionProof ? (
    <span className="block tool-preview-bg-success px-3 py-2 text-xs tool-preview-text [overflow-wrap:anywhere]">
      {item.proof?.description || 'Manually completed by user'}
    </span>
  ) : null;
  const cardToneClassName =
    item.status === 'completed'
      ? 'tool-preview-border-success tool-preview-bg-success'
      : item.status === 'cancelled'
        ? 'tool-preview-border-danger tool-preview-bg-danger'
        : item.status === 'in_progress' || item.status === 'processing'
          ? 'tool-preview-border-info tool-preview-bg-info'
          : 'tool-preview-border tool-preview-surface';
  const statusBadgeClassName =
    item.status === 'completed'
      ? `${glassBadgeClassName} tool-preview-border-success tool-preview-bg-success tool-preview-text-success`
      : item.status === 'cancelled'
        ? `${glassBadgeClassName} tool-preview-border-danger tool-preview-bg-danger tool-preview-text-danger`
        : item.status === 'in_progress' || item.status === 'processing'
          ? `${glassBadgeClassName} tool-preview-border-info tool-preview-bg-info tool-preview-text-info`
          : glassBadgeClassName;

  return (
    <div className={`${glassSurfaceClassName} ${cardToneClassName}`}>
      <div className="relative">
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
              <ExpandableText
                text={item.content}
                title="To-do"
                className={`text-xs leading-snug ${
                  item.status === 'completed' || item.status === 'cancelled'
                    ? 'tool-preview-secondary'
                    : 'tool-preview-text'
                }`}
              />
              {item.status === 'cancelled' && (item.cancelledReason || item.reasonNotPossible) && (
                <ExpandableText text={`${t('chat.reason')} ${item.cancelledReason || item.reasonNotPossible}`} title="To-do cancellation" className="mt-1 text-[11px] italic tool-preview-text-danger" />
              )}
              <div className="mt-1.5 flex items-center gap-2 text-[10px]">
                {item.status === 'completed' ? null : (
                  <span className={statusBadgeClassName}>
                    {getStatusLabel(item.status, t, item)}
                  </span>
                )}
                {item.createdAt && (
                  <span className="font-mono tool-preview-secondary">
                    {formatTimestamp(item.createdAt)}
                  </span>
                )}
              </div>
            </div>
            {item.status !== 'completed' && item.status !== 'cancelled' && (
              <div className="flex flex-shrink-0 items-center gap-0.5">
                {onMarkTodoDone && (
                  <button
                    type="button"
                    disabled={updating}
                    onClick={() => void updateTodo(onMarkTodoDone)}
                    className={`${glassIconButtonClassName} tool-preview-hover-border-success tool-preview-hover-bg-success tool-preview-hover-text-success`}
                    aria-label={t('chat.markTodoDone')}
                    title={t('chat.markTodoDone')}
                  >
                    <Check size={12} />
                  </button>
                )}
                {onCancelTodo && (
                  <button
                    type="button"
                    disabled={updating}
                    onClick={() => void updateTodo(onCancelTodo)}
                    className={`${glassIconButtonClassName} tool-preview-hover-border-danger tool-preview-hover-bg-danger tool-preview-hover-text-danger`}
                    aria-label={t('chat.cancelTask')}
                    title={t('chat.cancelTask')}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            )}
          </div>
          {item.status === 'completed' && item.proof && (
            <div className="w-full overflow-hidden border-t tool-preview-border md:flex-1 md:min-w-[240px] md:border-l md:border-t-0">
              <div
                {...(canExpandProofStream ? { role: 'button', tabIndex: 0 } : {})}
                onClick={canExpandProofStream ? () => onViewProof?.(item.proof!) : undefined}
                onKeyDown={e => {
                  if (canExpandProofStream && e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onViewProof?.(item.proof!);
                  }
                }}
                className={`${canExpandProofStream ? 'cursor-pointer' : ''} p-2.5`}
              >
                <div className="mb-1.5 text-[10px] uppercase tracking-wide tool-preview-secondary">
                  {proofAction ? `${proofLabel} • ${proofAction}` : proofLabel}
                </div>
                {proofFrameSrc ? (
                  <div
                    ref={proofViewportRef}
                    className={`${glassInsetClassName} overflow-hidden`}
                    style={{ maxHeight: TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX }}
                  >
                    <ExpandableSecureImage
                      src={proofFrameSrc}
                      alt={isManualUserCompletionProof ? item.proof.description || proofLabel : `${proofLabel} screenshot proof`}
                      dialogTitle={item.content}
                      containerClassName="w-full"
                      className="block h-auto w-full object-contain"
                      loading="lazy"
                      {...(manualCompletionFallback ? { fallback: manualCompletionFallback, errorFallback: manualCompletionFallback } : {})}
                    />
                  </div>
                ) : hasFormattedProof && proofExecution ? (
                  <TimelinePreviewViewport
                    execution={proofExecution}
                    onOpen={execution => onViewToolExecution(execution.id)}
                  >
                    <FormattedToolRequestAndResponse
                      execution={proofExecution}
                      sessionId={proofStream?.sessionId}
                      showResponse={true}
                      hideStreamPreview={true}
                    />
                  </TimelinePreviewViewport>
                ) : manualCompletionFallback ?? (
                  <div className="py-2 text-center text-[11px] tool-preview-secondary">{proofLabel}</div>
                )}
              </div>
              {streamId && onViewProof && (
                <div className="px-2.5 pb-2">
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      onViewProof(item.proof!);
                    }}
                    className="inline-flex items-center gap-1.5 text-[11px] tool-preview-text-info transition tool-preview-hover-text"
                  >
                    <ExternalLink size={12} />
                    {t('chat.viewLiveStream')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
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
  /** Session ID for live stream subscription */
  sessionId?: string | null;
  /** Callback when user clicks to cancel a todo */
  onCancelTodo?: (todoId: string) => void | Promise<void>;
  /** Callback when user clicks to mark a todo as done */
  onMarkTodoDone?: (todoId: string) => void | Promise<void>;
  /** Callback when user adds a new todo item */
  onAddTodo?: (content: string) => void | Promise<void>;
}

export const TodoListDialog = memo(function TodoListDialog({
  isOpen,
  onClose,
  todos,
  sessionId,
  onCancelTodo,
  onMarkTodoDone,
  onAddTodo,
}: TodoListDialogProps) {
  const { t } = useTypedTranslation();
  // Stack above the overlay that opened it (e.g. Notifications), never below.
  const zIndex = Math.max(100002, useContext(OverlayLayerContext) + 1);
  useEscapeToClose(isOpen, onClose, zIndex);
  const conversationToolExecutions = useSessionConversationStore(
    useCallback(
      state => {
        if (!sessionId) {
          return EMPTY_TOOL_EXECUTIONS;
        }
        return state.conversations[sessionId]?.toolExecutions ?? EMPTY_TOOL_EXECUTIONS;
      },
      [sessionId]
    )
  );
  const effectiveToolExecutions = conversationToolExecutions;

  // Subscribe to live stream store for real-time updates during active sessions
  const storeStreams = useLiveStreamStore(
    useCallback(
      state => {
        if (!sessionId) {
          return null;
        }
        return state.streams[sessionId] ?? null;
      },
      [sessionId]
    )
  );

  const [newTodoContent, setNewTodoContent] = useState('');
  const [isAddingTodo, setIsAddingTodo] = useState(false);
  const [visibleCount, setVisibleCount] = useState(TODO_BATCH_SIZE);
  const [selectedToolExecution, setSelectedToolExecution] = useState<ToolExecutionRecord | null>(
    null
  );
  const addTodoInputRef = useRef<HTMLInputElement>(null);
  const todoListRef = useRef<HTMLDivElement>(null);
  const olderTodosRef = useRef<HTMLDivElement>(null);
  const initializedListRef = useRef<HTMLDivElement | null>(null);
  const prependScrollRef = useRef<{ top: number; height: number } | null>(null);

  useEffect(() => {
    setVisibleCount(TODO_BATCH_SIZE);
  }, [isOpen, sessionId]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    if (!isOpen) {
      document.body.style.overflow = 'unset';
      return;
    }

    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen]);

  const totalTodos = todos?.length ?? 0;
  const hasOlderTodos = totalTodos > visibleCount;
  const visibleTodos = useMemo(() => todos?.slice(-visibleCount) ?? [], [todos, visibleCount]);

  useLayoutEffect(() => {
    const list = todoListRef.current;
    const previousScroll = prependScrollRef.current;
    prependScrollRef.current = null;
    if (!list || initializedListRef.current !== list) {
      initializedListRef.current = list;
      if (list) list.scrollTop = list.scrollHeight;
    } else if (previousScroll) {
      list.scrollTop = previousScroll.top + list.scrollHeight - previousScroll.height;
    }
  }, [isOpen, sessionId, visibleCount, totalTodos]);

  useEffect(() => {
    const list = todoListRef.current;
    const sentinel = olderTodosRef.current;
    if (!isOpen || !list || !sentinel || !hasOlderTodos) return;

    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting || prependScrollRef.current) return;
      observer.disconnect();
      prependScrollRef.current = { top: list.scrollTop, height: list.scrollHeight };
      setVisibleCount(visibleCount + TODO_BATCH_SIZE);
    }, { root: list, rootMargin: '64px 0px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [isOpen, sessionId, hasOlderTodos, visibleCount]);

  /** Find live stream for a proof based on the tool execution's windowId */
  const getProofStream = useCallback(
    (proof: SessionTodoProof): LiveStream | null => {
      const resolveStream = (streamId: string): LiveStream | null => {
        if (storeStreams) {
          const fromStore = storeStreams[streamId];
          if (fromStore) return fromStore;
        }
        return null;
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
        return null;
      };

      if (proof.streamId) {
        const stream = resolveStream(proof.streamId);
        if (stream) return stream;
        const windowMatch = resolveByWindowId(proof.streamId);
        if (windowMatch) return windowMatch;
      }

      const execution = effectiveToolExecutions.find(e => e.id === proof.id);
      if (execution) {
        const meta = resolveToolPreviewMetadata(execution);
        const sourceStreamId = typeof meta?.streamId === 'string' ? meta.streamId : undefined;
        if (sourceStreamId) {
          const stream = resolveStream(sourceStreamId);
          if (stream) return stream;
        }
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
    [storeStreams, effectiveToolExecutions]
  );

  /** Get the timestamp of a tool execution for frame correlation */
  const getProofTimestamp = useCallback(
    (proof: SessionTodoProof): number | undefined => {
      const execution = effectiveToolExecutions.find(e => e.id === proof.id);
      if (!execution?.timestamp) return undefined;
      return execution.timestamp instanceof Date
        ? execution.timestamp.getTime()
        : typeof execution.timestamp === 'number'
          ? execution.timestamp
          : undefined;
    },
    [effectiveToolExecutions]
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
        const execution = effectiveToolExecutions.find(e => e.id === item.proof!.id) ?? null;
        map.set(item.id, execution);
      }
    }
    return map;
  }, [visibleTodos, effectiveToolExecutions]);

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
      if (!sessionId) return;

      const stream = getProofStream(proof);
      if (!stream) {
        console.warn('[TodoListDialog] No stream found for proof:', proof.id);
        return;
      }

      const timestamp = getProofTimestamp(proof);
      window.dispatchEvent(
        new CustomEvent(`aglit-session-event-${sessionId}`, {
          detail: {
            type: 'live_stream_expand',
            streamId: stream.streamId,
            frameTimestamp: timestamp ?? null,
          },
        })
      );
    },
    [getProofStream, getProofTimestamp, sessionId]
  );

  const handleViewToolExecution = useCallback(
    (executionId: string) => {
      const execution = effectiveToolExecutions.find(entry => entry.id === executionId) ?? null;
      if (execution) {
        setSelectedToolExecution(execution);
      }
    },
    [effectiveToolExecutions]
  );

  if (!isOpen) {
    return null;
  }

  return ReactDOM.createPortal(
    <OverlayLayerContext.Provider value={zIndex}>
    <div className="fixed inset-0" style={{ zIndex }}>
      <button
        type="button"
        className="absolute inset-0 bg-slate-950/62 backdrop-blur-[3px] transition-opacity"
        aria-label={t('dialogs.closeDialog')}
        onClick={onClose}
      />
      <div className="pointer-events-none relative flex h-full items-center justify-center px-3 py-4 sm:px-6 sm:py-8">
        <div className="pointer-events-auto w-full max-w-[min(92vw,42rem)]">
          <AnchoredDialog
            isOpen={true}
            onClose={onClose}
            title={t('chat.sessionTodoList')}
            description={t('chat.todoListDescription')}
            widthClassName="w-full"
            compact={true}
            bodyClassName="px-3 py-3 sm:px-4 sm:py-4"
            footerClassName="px-3 py-3 sm:px-4 sm:py-4"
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
                    className="min-w-0 flex-1 rounded-full border tool-preview-border tool-preview-surface px-3 py-2 text-xs tool-preview-text shadow-sm placeholder:text-[var(--aglit-color-secondary)] focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-100 disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddTodo()}
                    disabled={isAddingTodo || !newTodoContent.trim()}
                    className={`inline-flex items-center gap-1.5 ${anchoredDialogPrimaryButtonClassName}`}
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
            {totalTodos > 0 ? (
              <div
                key={sessionId}
                ref={todoListRef}
                className="relative max-h-[54vh] overflow-y-auto overscroll-contain [overflow-anchor:none]"
              >
                {hasOlderTodos && (
                  <div ref={olderTodosRef} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-px" />
                )}
                <div className="space-y-2">
                  {visibleTodos.map(item => (
                    <TodoItemCard
                      key={item.id}
                      item={item}
                      proofStream={proofStreamsMap.get(item.id) ?? null}
                      proofExecution={proofExecutionsMap.get(item.id) ?? null}
                      onViewProof={handleViewProof}
                      onViewToolExecution={handleViewToolExecution}
                      onCancelTodo={onCancelTodo}
                      onMarkTodoDone={onMarkTodoDone}
                    />
                  ))}
                </div>
              </div>
            ) : (
              <div className="px-3 py-8 text-center text-[11px] tool-preview-secondary">
                {t('chat.noTasksYet')}
              </div>
            )}
          </AnchoredDialog>
        </div>
      </div>
      {selectedToolExecution && (
        <ToolDetailDialog
          execution={selectedToolExecution}
          onClose={() => setSelectedToolExecution(null)}
          sessionId={sessionId}
          resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
        />
      )}
    </div>
    </OverlayLayerContext.Provider>,
    document.body
  );
});
