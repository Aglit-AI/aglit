import React from 'react';

import { ConversationSummary, SessionPausedAction } from '@aglit-ai/types';
import {
  AlertTriangle,
  Bot,
  FlaskConical,
  GitBranch,
  MessageCircle,
  Sparkles,
  Square,
} from 'lucide-react';

import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import {
  ActivePausedAction,
  ActiveSessionEntry,
  useSessionStreamingStore,
} from '../stores/sessionStreamingStore';

export type CustomConversationTag =
  | 'agent-test'
  | 'tool-test'
  | 'delegation-child'
  | 'delegation-parent';

export interface RecentConversationContext {
  isActive: boolean;
  isSynthetic: boolean;
  activeEntry?: ActiveSessionEntry;
  source?: 'history' | 'active' | 'custom';
  customTag?: CustomConversationTag;
  metadata?: Record<string, any>;
  disabled?: boolean;
}

interface CustomConversationEntry {
  summary: ConversationSummary;
  context?: Partial<RecentConversationContext>;
}

interface RecentConversationsPanelProps {
  onConversationClick?: (summary: ConversationSummary, context: RecentConversationContext) => void;
  onCancelActiveSession?: (summary: ConversationSummary, context: RecentConversationContext) => void;
  title?: string;
  emptyStateMessage?: string;
  customEntries?: CustomConversationEntry[];
  includeRecentHistory?: boolean;
  includeActiveSessions?: boolean;
  hideHeader?: boolean;
  cancellingSessionIds?: string[];
}

export function RecentConversationsPanel({
  onConversationClick,
  onCancelActiveSession,
  title = 'Recents',
  emptyStateMessage = 'No recent sessions',
  customEntries = [],
  includeRecentHistory = true,
  includeActiveSessions = true,
  hideHeader = false,
  cancellingSessionIds = [],
}: RecentConversationsPanelProps) {
  const summaries = useSessionHistoryStore(state => state.summaries);
  const loading = useSessionHistoryStore(state => state.loading);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);

  React.useEffect(() => {
    console.log('📡 [RecentConversations] activeSessions changed', activeSessions);
  }, [activeSessions]);

  // Load conversations on mount
  React.useEffect(() => {
    if (!includeRecentHistory) {
      return;
    }
    loadRecentConversations(20);
  }, [includeRecentHistory, loadRecentConversations]);

  // Track previous active session count to detect when sessions complete
  const prevActiveCountRef = React.useRef<number>(0);

  // Refresh conversations when sessions complete
  React.useEffect(() => {
    if (!includeRecentHistory) {
      prevActiveCountRef.current = Object.keys(activeSessions).length;
      return;
    }

    const currentActiveIds = Object.keys(activeSessions);
    const currentActiveCount = currentActiveIds.length;
    const prevActiveCount = prevActiveCountRef.current;

    if (prevActiveCount > 0 && currentActiveCount === 0) {
      console.log('🔄 [RecentConversations] Session completed, refreshing list');
      loadRecentConversations(20);
    }

    if (prevActiveCount > currentActiveCount) {
      loadRecentConversations(20);
    }

    prevActiveCountRef.current = currentActiveCount;
  }, [activeSessions, includeRecentHistory, loadRecentConversations]);

  const formatRelativeTime = (value: Date | string | number) => {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    const minutes = Math.floor(diff / (1000 * 60));
    const hours = Math.floor(diff / (1000 * 60 * 60));
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));

    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes}m ago`;
    if (hours < 24) return `${hours}h ago`;
    if (days < 7) return `${days}d ago`;
    return date.toLocaleDateString();
  };

  const displaySummaries = React.useMemo(() => {
    const convertPausedAction = (
      input: ActivePausedAction | SessionPausedAction | null | undefined
    ): SessionPausedAction | null => {
      if (!input) {
        return input ?? null;
      }

      if (input.createdAt instanceof Date) {
        return input as SessionPausedAction;
      }

      const createdAt =
        typeof input.createdAt === 'string'
          ? new Date(input.createdAt)
          : new Date(input.createdAt ?? Date.now());
      const updatedAt = input.updatedAt
        ? typeof input.updatedAt === 'string'
          ? new Date(input.updatedAt)
          : new Date(input.updatedAt)
        : undefined;

      return {
        id: input.id,
        type: input.type,
        status: input.status,
        createdAt,
        updatedAt,
        agentId: input.agentId || 'unknown-agent',
        sessionId: input.sessionId,
        tool: {
          name: input.tool.name,
          resolvedId: input.tool.resolvedId,
          arguments: input.tool.arguments,
        },
        message: input.message,
      };
    };

    const entries = new Map<
      string,
      {
        summary: ConversationSummary;
        isActive: boolean;
        isSynthetic: boolean;
        activeEntry?: ActiveSessionEntry;
        source?: 'history' | 'active' | 'custom';
        customTag?: CustomConversationTag;
        metadata?: Record<string, any>;
        disabled?: boolean;
      }
    >();
    const cancellingSet = new Set(cancellingSessionIds);

    const sourceSummaries = includeRecentHistory ? summaries : [];

    for (const summary of sourceSummaries) {
      const normalizedSummary: ConversationSummary = {
        ...summary,
        lastActivity:
          summary.lastActivity instanceof Date
            ? summary.lastActivity
            : new Date(summary.lastActivity),
      };
      entries.set(summary.id, {
        summary: normalizedSummary,
        isActive: false,
        isSynthetic: false,
        source: 'history',
      });
    }

    const coerceDate = (input: Date | string | number) =>
      input instanceof Date ? input : new Date(input);

    if (includeActiveSessions) {
      Object.entries(activeSessions).forEach(([sessionId, activeEntry]) => {
        const existing = entries.get(sessionId);
        const lastActivity = activeEntry.lastActivity ?? activeEntry.startedAt;
        const pausedAction =
          convertPausedAction(activeEntry.pausedAction) ?? existing?.summary.pausedAction ?? null;
        const pendingFlag = Boolean(
          (pausedAction && pausedAction.status === 'pending') ||
            activeEntry.hasPendingApproval === true
        );

        const syntheticSummary: ConversationSummary = existing?.summary ?? {
          id: sessionId,
          agentId: activeEntry.agentId || 'unknown-agent',
          agentName: activeEntry.agentName || activeEntry.agentId || 'Active session',
          title: activeEntry.title || 'Active session',
          lastActivity: new Date(lastActivity),
          messageCount: 0,
          toolExecutionCount: 0,
          hasErrors: false,
          hasPendingApproval: pendingFlag,
          pausedAction,
          preview: undefined,
        };

        const mergedSummary = existing
          ? {
              ...existing.summary,
              title: activeEntry.title || existing.summary.title,
              agentName: activeEntry.agentName || existing.summary.agentName,
              lastActivity: activeEntry.lastActivity
                ? coerceDate(activeEntry.lastActivity)
                : existing.summary.lastActivity,
              hasPendingApproval: pendingFlag,
              pausedAction,
            }
          : { ...syntheticSummary, hasPendingApproval: pendingFlag, pausedAction };

        entries.set(sessionId, {
          summary: {
            ...mergedSummary,
            hasPendingApproval: pendingFlag,
            pausedAction,
          },
          isActive: true,
          isSynthetic: !existing,
          activeEntry,
          source: existing?.source ?? 'active',
          customTag: existing?.customTag,
          metadata: existing?.metadata,
          disabled: existing?.disabled,
        });
      });
    }

    customEntries.forEach(entry => {
      if (!entry || !entry.summary) {
        return;
      }

      const summary: ConversationSummary = {
        ...entry.summary,
        lastActivity:
          entry.summary.lastActivity instanceof Date
            ? entry.summary.lastActivity
            : new Date(entry.summary.lastActivity),
      };

      const context = entry.context ?? {};
      entries.set(summary.id, {
        summary,
        isActive: Boolean(context.isActive),
        isSynthetic: context.isSynthetic ?? true,
        activeEntry: context.activeEntry,
        source: context.source ?? 'custom',
        customTag: context.customTag,
        metadata: context.metadata,
        disabled: context.disabled,
      });
    });

    entries.forEach((value, sessionId) => {
      if (cancellingSet.has(sessionId)) {
        value.disabled = true;
        value.metadata = {
          ...(value.metadata ?? {}),
          statusLabel: value.metadata?.statusLabel ?? 'Stopping…',
        };
      }
    });

    const sorted = Array.from(entries.values()).sort((a, b) => {
      const aTime = new Date(a.summary.lastActivity).getTime();
      const bTime = new Date(b.summary.lastActivity).getTime();
      return bTime - aTime;
    });

    return sorted;
  }, [
    activeSessions,
    cancellingSessionIds,
    customEntries,
    includeActiveSessions,
    includeRecentHistory,
    summaries,
  ]);

  const handleConversationClick = (
    item: ConversationSummary,
    context: RecentConversationContext
  ) => {
    if (onConversationClick) {
      onConversationClick(item, context);
    }
  };

  return (
    <div className="flex flex-col flex-1 overflow-hidden relative rounded-b-[18px]">
      {!hideHeader && (
        <div className="px-3 py-2 pb-1 flex-shrink-0">
          <div className="text-xs font-semibold text-slate-400">{title}</div>
        </div>
      )}

      {/* Conversations List */}
      <div className="flex-1 overflow-y-auto px-2 pb-8 scrollbar-hide">
        {loading && displaySummaries.length === 0 ? (
          <div className="py-2 text-center text-xs text-slate-400">Loading...</div>
        ) : displaySummaries.length === 0 ? (
          <div className="py-2 text-center text-xs text-slate-400">{emptyStateMessage}</div>
        ) : (
          <div className="space-y-1">
            {displaySummaries.map(entry => {
              const { summary, isActive, isSynthetic, activeEntry, source, customTag, metadata, disabled } =
                entry;
              const context: RecentConversationContext = {
                isActive,
                isSynthetic,
                activeEntry,
                source,
                customTag,
                metadata,
                disabled,
              };

              return (
                <button
                  key={summary.id}
                  onClick={() => handleConversationClick(summary, context)}
                  className={`group relative w-full rounded-lg p-2 text-left transition-all hover:bg-slate-900/40 ${disabled ? 'opacity-60 cursor-not-allowed hover:bg-transparent' : ''}`}
                  disabled={disabled}
                >
                  {isActive && activeEntry?.streamId && onCancelActiveSession ? (
                    <button
                      type="button"
                      onClick={event => {
                        event.stopPropagation();
                        onCancelActiveSession(summary, context);
                      }}
                      className="absolute top-2 right-2 inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-600/60 bg-slate-800/70 text-slate-200 hover:border-red-400/60 hover:text-red-200 hover:bg-red-500/20 transition disabled:opacity-50 disabled:cursor-not-allowed"
                      title="Stop live stream"
                      disabled={disabled}
                    >
                      <Square size={12} />
                    </button>
                  ) : null}
                  <div className="flex flex-col gap-1">
                    <div className="flex items-start gap-2">
                      {summary.hasPendingApproval ? (
                        <AlertTriangle
                          size={14}
                          className="mt-[2px] flex-shrink-0 text-amber-300"
                        />
                      ) : customTag === 'agent-test' ? (
                        <Bot size={14} className="mt-[2px] flex-shrink-0 text-emerald-300" />
                      ) : customTag === 'tool-test' ? (
                        <FlaskConical size={14} className="mt-[2px] flex-shrink-0 text-sky-300" />
                      ) : customTag === 'delegation-child' || customTag === 'delegation-parent' ? (
                        <GitBranch size={14} className="mt-[2px] flex-shrink-0 text-blue-300" />
                      ) : isActive ? (
                        <div className="flex-shrink-0 flex items-center gap-[2px] mt-[2px]">
                          <span
                            className="w-1 h-1 rounded-full bg-emerald-400 animate-bounce"
                            style={{ animationDelay: '0ms', animationDuration: '900ms' }}
                          />
                          <span
                            className="w-1 h-1 rounded-full bg-emerald-400 animate-bounce"
                            style={{ animationDelay: '220ms', animationDuration: '900ms' }}
                          />
                          <span
                            className="w-1 h-1 rounded-full bg-emerald-400 animate-bounce"
                            style={{ animationDelay: '440ms', animationDuration: '900ms' }}
                          />
                        </div>
                      ) : (
                        <MessageCircle size={12} className="mt-0.5 flex-shrink-0 text-slate-400" />
                      )}
                      <div className="min-w-0 flex-1 truncate text-xs font-medium text-slate-200">
                        {summary.title || (isActive ? 'Active session' : 'Session')}
                      </div>
                      {metadata?.badge ? (
                        <span className="flex-shrink-0 text-[10px] uppercase tracking-wide text-blue-300 bg-blue-500/10 border border-blue-400/30 rounded-full px-2 py-[2px]">
                          {metadata.badge}
                        </span>
                      ) : customTag === 'agent-test' || customTag === 'tool-test' ? (
                        <Sparkles size={12} className="text-blue-300 flex-shrink-0" />
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2 text-[10px] text-slate-400">
                      <span className="flex-shrink-0">{summary.agentName}</span>
                      <span className="flex-shrink-0">•</span>
                      <span className="flex-shrink-0">{formatRelativeTime(summary.lastActivity)}</span>
                      {metadata?.statusLabel && (
                        <>
                          <span className="flex-shrink-0">•</span>
                          <span className="flex-shrink-0">{metadata.statusLabel}</span>
                        </>
                      )}
                    </div>
                    {summary.preview && (
                      <div className="text-[10px] text-slate-400/80 line-clamp-2">
                        {summary.preview}
                      </div>
                    )}
                    {summary.hasErrors && (
                      <div className="text-[10px] text-red-400">Has errors</div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom fade effect to indicate scrollable content */}
      {displaySummaries.length > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 rounded-b-[18px] bg-gradient-to-t from-slate-900/40 via-slate-900/10 to-transparent dark:from-slate-900/45 dark:via-slate-900/18" />
      )}
    </div>
  );
}
