/**
 * Chats Sidebar - Slide-out panel showing user's conversation history
 * with real-time status indicators for active and pending sessions.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';
import type { components } from '@aglit-ai/types';

import anywhereAccessScreenshot from '../assets/anywhere-access-setup.png';
import { useActiveSessionsStream } from '../hooks/useActiveSessionsStream';
import { useAuth } from '../hooks/useAuth';
import { useTypedTranslation } from '../i18n';
import { buildUserChatPath } from '../utils/chatPaths';
import { invokeRemoteRuntime, isRemoteSessionSetupRequiredError } from '../utils/remoteSessionApi';
import { getBuilderContextForAgentId, resolveRootAgentContext } from '../utils/rootAgentContext';
import { AnywhereAccessHint } from './AnywhereAccessHint';
import { AnywhereAccessSetupDialog } from './AnywhereAccessSetupDialog';
import {
  AlertCircle,
  AlertTriangle,
  Clock,
  Hash,
  Loader2,
  MessageSquare,
  Search,
  X,
} from './icons';

type ConversationSummary = components['schemas']['RemoteConversationSummary'] & {
  preview?: string | null;
  agentName: string;
  lastActivity: string;
  toolExecutionCount?: number;
  hasErrors?: boolean;
};

interface DisplayConversation extends ConversationSummary {
  isActive: boolean;
}

interface SearchResult {
  sessionId: string;
  agentId: string;
  title: string;
  snippet: string;
  lastActivity: string;
  score: number;
}

interface ChatsSidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

const CHATS_PAGE_SIZE = 20;
const SCROLL_THRESHOLD_PX = 160;
const ROOT_AGENT_ID = 'root-agent';
const DEVICE_SETUP_REQUIRED = 'device_setup_required';

const resolveRemotePreviewFrameSrc = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('data:')) {
    return trimmed;
  }
  if (trimmed.startsWith('/remote-access/')) {
    return trimmed;
  }
  if (trimmed.startsWith('/session-assets/')) {
    return `/remote-access/api${trimmed}`;
  }
  return trimmed;
};

// Strip <x_aglit_ai_pasted> tags from text (used in chat input for pill rendering)
const stripPastedTags = (text: string): string => {
  if (!text) return text;
  return text.replace(/<x_aglit_ai_pasted>/g, '').replace(/<\/x_aglit_ai_pasted>/g, '');
};

/**
 * Animated bouncing dots indicator for active sessions
 */
function ActiveIndicator() {
  return (
    <div className="flex items-center gap-[2px]">
      <span
        className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-bounce"
        style={{ animationDelay: '0ms', animationDuration: '900ms' }}
      />
      <span
        className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-bounce"
        style={{ animationDelay: '220ms', animationDuration: '900ms' }}
      />
      <span
        className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-bounce"
        style={{ animationDelay: '440ms', animationDuration: '900ms' }}
      />
    </div>
  );
}

export function ChatsSidebar({ isOpen, onClose }: ChatsSidebarProps) {
  const { t } = useTypedTranslation();
  const { user } = useAuth();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAnywhereAccessDialog, setShowAnywhereAccessDialog] = useState(false);
  const openedAnywhereAccessDialogRef = useRef(false);
  const [totalCount, setTotalCount] = useState(0);
  const [requestedLimit, setRequestedLimit] = useState(CHATS_PAGE_SIZE);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [failedPreviewFrameBySessionId, setFailedPreviewFrameBySessionId] = useState<
    Record<string, string>
  >({});
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fetchInFlightRef = useRef(false);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showSearchResults, setShowSearchResults] = useState(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Subscribe to active sessions stream for real-time status
  const { sessions: activeSessions } = useActiveSessionsStream({
    enabled: isOpen,
  });

  const loadConversations = useCallback(
    async (limit?: number, options: { incremental?: boolean } = {}) => {
      if (!isOpen) {
        return;
      }

      const effectiveLimit = typeof limit === 'number' ? limit : requestedLimit;
      const incremental = options.incremental === true;

      if (fetchInFlightRef.current) {
        return;
      }

      fetchInFlightRef.current = true;

      if (incremental) {
        setIsLoadingMore(true);
      } else {
        setIsLoading(true);
        setError(null);
      }

      try {
        const data = await invokeRemoteRuntime<
          typeof RuntimeApiEndpoint.LIST_CHATS,
          {
            success?: boolean;
            conversations?: components['schemas']['RemoteConversationSummary'][];
            totalCount?: number;
          }
        >(RuntimeApiEndpoint.LIST_CHATS, {
          input: {
            limit: effectiveLimit,
          },
        });

        if (data.success === false) {
          if (!incremental) {
            setConversations([]);
            setTotalCount(0);
          }
          return;
        }

        const listRaw: components['schemas']['RemoteConversationSummary'][] = Array.isArray(
          data.conversations
        )
          ? data.conversations
          : Array.isArray((data as any).summaries)
            ? (data as any).summaries
            : [];

        const normalized: ConversationSummary[] = listRaw.map(conv => ({
          id: conv.id,
          agentId: conv.agentId,
          agentName: conv.agentName ?? '',
          title: conv.title ?? '',
          lastActivity: conv.lastActivity ?? new Date().toISOString(),
          messageCount: typeof conv.messageCount === 'number' ? conv.messageCount : 0,
          toolExecutionCount:
            typeof (conv as any).toolExecutionCount === 'number'
              ? (conv as any).toolExecutionCount
              : 0,
          hasPendingApproval: conv.hasPendingApproval,
          preview: (conv as any).preview ?? null,
          hasErrors: (conv as any).hasErrors ?? false,
        }));

        setConversations(normalized);
        setRequestedLimit(prev => (prev === effectiveLimit ? prev : effectiveLimit));
        setTotalCount(typeof data.totalCount === 'number' ? data.totalCount : normalized.length);
      } catch (error) {
        console.error('Failed to load conversations:', error);
        const status = (error as any)?.status;
        const requiresSetup = isRemoteSessionSetupRequiredError(error);
        const message = error instanceof Error ? error.message : 'Failed to load conversations';
        const resolvedMessage = requiresSetup
          ? DEVICE_SETUP_REQUIRED
          : status === 404
            ? ''
            : message;
        if (!incremental) {
          setError(resolvedMessage || null);
          setConversations([]);
          setTotalCount(0);
        } else {
          setError(prev => prev ?? resolvedMessage);
        }
      } finally {
        if (incremental) {
          setIsLoadingMore(false);
        } else {
          setIsLoading(false);
        }
        fetchInFlightRef.current = false;
      }
    },
    [isOpen, requestedLimit]
  );

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setRequestedLimit(CHATS_PAGE_SIZE);
    setTotalCount(0);
    void loadConversations(CHATS_PAGE_SIZE);
  }, [isOpen, loadConversations]);

  useEffect(() => {
    if (error === DEVICE_SETUP_REQUIRED && !openedAnywhereAccessDialogRef.current) {
      openedAnywhereAccessDialogRef.current = true;
      setShowAnywhereAccessDialog(true);
    }
  }, [error]);

  // Search conversations
  const searchChats = useCallback(
    async (query: string) => {
      const normalizedQuery = query.trim().toLowerCase();
      if (!normalizedQuery) {
        setSearchResults([]);
        setShowSearchResults(false);
        return;
      }

      setIsSearching(true);
      try {
        const results = conversations
          .filter(conversation => {
            const haystack = [
              conversation.title,
              conversation.preview,
              conversation.agentName,
              conversation.id,
            ]
              .filter((value): value is string => typeof value === 'string')
              .join(' ')
              .toLowerCase();
            return haystack.includes(normalizedQuery);
          })
          .slice(0, 20)
          .map(
            (conversation, index): SearchResult => ({
              sessionId: conversation.id,
              agentId: conversation.agentId,
              title: conversation.title || 'Untitled chat',
              snippet: conversation.preview || conversation.agentName || '',
              lastActivity: conversation.lastActivity,
              score: 20 - index,
            })
          );
        setSearchResults(results);
        setShowSearchResults(true);
      } catch (err: any) {
        console.error('Search error:', err);
        // Show more specific error for debugging
        const errorMessage = err?.message || err?.error || String(err);
        console.error('Search error details:', {
          message: errorMessage,
          status: err?.status,
          code: err?.code,
        });
        setSearchResults([]);
        setShowSearchResults(true);
      } finally {
        setIsSearching(false);
      }
    },
    [conversations]
  );

  const handleSearchChange = useCallback(
    (value: string) => {
      setSearchQuery(value);

      // Clear previous debounce timer
      if (searchDebounceRef.current) {
        clearTimeout(searchDebounceRef.current);
      }

      if (!value.trim()) {
        setSearchResults([]);
        setShowSearchResults(false);
        // Reload conversations when clearing search in case they were lost
        if (conversations.length === 0 && !isLoading && !error) {
          void loadConversations(requestedLimit);
        }
        return;
      }

      // Debounce search
      searchDebounceRef.current = setTimeout(() => {
        void searchChats(value);
      }, 300);
    },
    [searchChats, conversations.length, isLoading, error, loadConversations, requestedLimit]
  );

  const clearSearch = useCallback(() => {
    setSearchQuery('');
    setSearchResults([]);
    setShowSearchResults(false);
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    // Reload conversations when clearing search in case they were lost
    if (conversations.length === 0 && !isLoading && !error) {
      void loadConversations(requestedLimit);
    }
  }, [conversations.length, isLoading, error, loadConversations, requestedLimit]);

  // Clear search when sidebar closes
  useEffect(() => {
    if (!isOpen) {
      clearSearch();
    }
  }, [isOpen, clearSearch]);

  // Merge conversations with active session state
  const displayConversations = useMemo((): DisplayConversation[] => {
    return conversations.map(conv => {
      const activeSession = activeSessions.get(conv.id);
      const isActive = activeSession?.status === 'active';
      return {
        ...conv,
        isActive,
      };
    });
  }, [conversations, activeSessions]);

  const previewFrameSrcBySessionId = useMemo(() => {
    const result = new Map<string, string>();
    for (const conversation of conversations) {
      const sessionContext =
        conversation.sessionContext && typeof conversation.sessionContext === 'object'
          ? (conversation.sessionContext as Record<string, unknown>)
          : null;
      const previewFramePath =
        typeof sessionContext?.recentPreviewFramePath === 'string' &&
        sessionContext.recentPreviewFramePath.trim().length > 0
          ? sessionContext.recentPreviewFramePath.trim()
          : null;
      const previewFrameSrc = resolveRemotePreviewFrameSrc(previewFramePath);
      if (previewFrameSrc) {
        result.set(conversation.id, previewFrameSrc);
      }
    }
    return result;
  }, [conversations]);

  useEffect(() => {
    setFailedPreviewFrameBySessionId(previous => {
      const entries = Object.entries(previous);
      if (entries.length === 0) {
        return previous;
      }
      let changed = false;
      const next: Record<string, string> = {};
      for (const [sessionId, failedSrc] of entries) {
        const currentSrc = previewFrameSrcBySessionId.get(sessionId);
        if (currentSrc && currentSrc === failedSrc) {
          next[sessionId] = failedSrc;
        } else {
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [previewFrameSrcBySessionId]);

  const resolvePreviewFrameSrc = useCallback(
    (sessionId: string): string | null => {
      const src = previewFrameSrcBySessionId.get(sessionId);
      if (!src) {
        return null;
      }
      return failedPreviewFrameBySessionId[sessionId] === src ? null : src;
    },
    [failedPreviewFrameBySessionId, previewFrameSrcBySessionId]
  );

  const hasMoreConversations = useMemo(() => {
    if (totalCount > 0) {
      return conversations.length < totalCount;
    }
    return conversations.length >= requestedLimit;
  }, [conversations.length, requestedLimit, totalCount]);

  const handleLoadMore = useCallback(() => {
    if (!isOpen || !hasMoreConversations || fetchInFlightRef.current) {
      return;
    }

    const nextLimit =
      totalCount > 0
        ? Math.min(totalCount, requestedLimit + CHATS_PAGE_SIZE)
        : requestedLimit + CHATS_PAGE_SIZE;
    void loadConversations(nextLimit, { incremental: true });
  }, [hasMoreConversations, isOpen, loadConversations, requestedLimit, totalCount]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const element = containerRef.current;
    if (!element) {
      return;
    }

    const onScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = element;
      if (scrollHeight - scrollTop - clientHeight <= SCROLL_THRESHOLD_PX) {
        void handleLoadMore();
      }
    };

    element.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      element.removeEventListener('scroll', onScroll);
    };
  }, [handleLoadMore, isOpen]);

  useEffect(() => {
    if (
      !isOpen ||
      !hasMoreConversations ||
      isLoadingMore ||
      fetchInFlightRef.current ||
      !containerRef.current
    ) {
      return;
    }

    const element = containerRef.current;
    if (element.scrollHeight <= element.clientHeight + 16) {
      void handleLoadMore();
    }
  }, [conversations.length, handleLoadMore, hasMoreConversations, isLoadingMore, isOpen]);

  const handleConversationClick = (conversation: ConversationSummary) => {
    const builderContext = getBuilderContextForAgentId(conversation.agentId);
    if (builderContext) {
      const contextPayload = resolveRootAgentContext(builderContext.contextId);
      const builderPath = buildUserChatPath(ROOT_AGENT_ID, {
        sessionId: conversation.id,
        context: contextPayload.sessionContext,
        examplePhraseFilter: contextPayload.examplePhraseTagFilter ?? null,
        mode: 'text',
      });
      window.location.assign(builderPath);
      return;
    }

    window.location.assign(
      buildUserChatPath(conversation.agentId, { sessionId: conversation.id, mode: 'text' })
    );
  };

  const handleSearchResultClick = useCallback(
    (result: SearchResult) => {
      clearSearch();
      const builderContext = getBuilderContextForAgentId(result.agentId);
      if (builderContext) {
        const contextPayload = resolveRootAgentContext(builderContext.contextId);
        const builderPath = buildUserChatPath(ROOT_AGENT_ID, {
          sessionId: result.sessionId,
          context: contextPayload.sessionContext,
          examplePhraseFilter: contextPayload.examplePhraseTagFilter ?? null,
          mode: 'text',
        });
        window.location.assign(builderPath);
        return;
      }
      window.location.assign(
        buildUserChatPath(result.agentId, { sessionId: result.sessionId, mode: 'text' })
      );
    },
    [clearSearch]
  );

  const timeAgo = (date: Date | string) => {
    const now = new Date();
    const lastActivity = new Date(date);
    const diffMs = now.getTime() - lastActivity.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffDays > 0) return t('common.time.daysAgo', { count: diffDays });
    if (diffHours > 0) return t('common.time.hoursAgo', { count: diffHours });
    if (diffMins > 0) return t('common.time.minutesAgo', { count: diffMins });
    return t('common.time.justNow');
  };

  if (!isOpen) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 transition-opacity"
        onClick={onClose}
      />

      {/* Sidebar */}
      <div className="fixed top-0 left-0 h-full w-full sm:w-[500px] bg-gradient-to-b from-gray-900 to-black border-r border-blue-400/20 shadow-2xl z-50 flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-blue-400/20">
          <div className="flex items-center gap-3">
            <MessageSquare className="w-5 h-5 text-blue-400" />
            <h2 className="text-xl font-bold text-white">{t('webApp.yourConversations')}</h2>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-800 rounded-lg transition-colors">
            <X className="w-5 h-5 text-gray-400" />
          </button>
        </div>

        {/* Search Bar */}
        <div className="px-6 py-3 border-b border-blue-400/10">
          <div className="relative flex items-center">
            <Search className="absolute left-3 w-4 h-4 text-gray-500 pointer-events-none" />
            <input
              type="text"
              placeholder={t('webApp.searchConversations')}
              value={searchQuery}
              onChange={e => handleSearchChange(e.target.value)}
              className="w-full pl-10 pr-10 py-2.5 bg-gray-800/50 border border-blue-400/20 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-400/50 text-sm"
            />
            {searchQuery && (
              <button
                onClick={clearSearch}
                className="absolute right-8 p-1 hover:bg-gray-700 rounded transition-colors"
              >
                <X className="w-4 h-4 text-gray-400" />
              </button>
            )}
            {isSearching && (
              <Loader2 className="absolute right-3 w-4 h-4 animate-spin text-blue-400" />
            )}
          </div>
        </div>

        {/* Content */}
        <div ref={containerRef} className="flex-1 overflow-y-auto p-6">
          {showSearchResults ? (
            // Search Results
            searchResults.length > 0 ? (
              <div className="space-y-3">
                <p className="text-sm font-medium text-slate-600 mb-3">
                  {t('webApp.sidebar.searchResultsCount', {
                    count: searchResults.length,
                    query: searchQuery,
                  })}
                </p>
                {searchResults.map(result => (
                  <button
                    key={result.sessionId}
                    onClick={() => handleSearchResultClick(result)}
                    className="w-full text-left p-4 rounded-lg border border-slate-200 bg-white text-slate-900 shadow-sm transition-all hover:border-blue-300 hover:bg-blue-50/40 hover:shadow-md"
                  >
                    <div className="flex items-start gap-2">
                      <Search className="w-4 h-4 text-blue-500 flex-shrink-0 mt-1" />
                      <div className="flex-1 min-w-0">
                        <h3 className="font-semibold text-slate-950 truncate">{result.title}</h3>
                        <p className="text-sm text-slate-600 line-clamp-2 mt-1">
                          {stripPastedTags(result.snippet.replace(/<\/?mark>/g, ''))}
                        </p>
                        <div className="flex items-center gap-2 text-xs text-slate-500 mt-2">
                          <span>{result.agentId}</span>
                          <span>•</span>
                          <span>{timeAgo(result.lastActivity)}</span>
                        </div>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            ) : !isSearching ? (
              <div className="text-center py-16">
                <Search className="w-12 h-12 text-gray-600 mx-auto mb-4" />
                <h3 className="text-lg font-semibold text-gray-400 mb-2">
                  {t('webApp.noResults')}
                </h3>
                <p className="text-gray-500">
                  {t('webApp.noConversationsMatch', { query: searchQuery })}
                </p>
              </div>
            ) : null
          ) : isLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-8 h-8 animate-spin text-blue-400" />
              <span className="ml-3 text-gray-400">{t('webApp.loadingConversations')}</span>
            </div>
          ) : error ? (
            <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-6 text-center">
              <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-2" />
              {error === DEVICE_SETUP_REQUIRED ? (
                <AnywhereAccessHint onOpenDialog={() => setShowAnywhereAccessDialog(true)}>
                  {t('webApp.sidebar.finishVerification')}
                </AnywhereAccessHint>
              ) : (
                <p className="text-red-400">{error}</p>
              )}
              <button
                onClick={() => void loadConversations(requestedLimit)}
                className="mt-4 px-4 py-2 bg-red-600 hover:bg-red-700 rounded-lg text-sm transition-colors"
              >
                {t('common.action.retry')}
              </button>
            </div>
          ) : displayConversations.length === 0 ? (
            <div className="text-center py-16">
              <MessageSquare className="w-16 h-16 text-gray-600 mx-auto mb-4" />
              <h3 className="text-xl font-semibold text-gray-400 mb-2">
                {t('webApp.noConversationsFound')}
              </h3>
              <p className="text-gray-500">{t('webApp.startChatting')}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {displayConversations.map(conversation => (
                <button
                  key={conversation.id}
                  onClick={() => handleConversationClick(conversation)}
                  className="w-full text-left p-4 rounded-lg border bg-gray-800/50 border-blue-400/20 hover:border-blue-400/50 hover:bg-gray-800 transition-all"
                >
                  {resolvePreviewFrameSrc(conversation.id) ? (
                    <div className="mb-3 overflow-hidden rounded-lg border border-blue-400/15 bg-black/30">
                      <img
                        src={resolvePreviewFrameSrc(conversation.id) ?? undefined}
                        alt={
                          stripPastedTags(conversation.title || '') || t('webApp.sidebar.untitled')
                        }
                        className="h-28 w-full object-cover object-center"
                        loading="lazy"
                        onError={event => {
                          const failedSrc =
                            event.currentTarget.currentSrc || event.currentTarget.src;
                          if (!failedSrc) {
                            return;
                          }
                          setFailedPreviewFrameBySessionId(previous => ({
                            ...previous,
                            [conversation.id]: failedSrc,
                          }));
                        }}
                      />
                    </div>
                  ) : null}
                  <div className="flex items-start justify-between mb-2">
                    <div className="flex items-start gap-2 flex-1 min-w-0">
                      {/* Status indicator */}
                      <div className="flex-shrink-0 mt-1">
                        {conversation.hasPendingApproval ? (
                          <AlertTriangle className="w-4 h-4 text-amber-400" />
                        ) : conversation.isActive ? (
                          <ActiveIndicator />
                        ) : (
                          <MessageSquare className="w-4 h-4 text-slate-400" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <h3 className="font-semibold text-white truncate">
                          {stripPastedTags(conversation.title || '') ||
                            t('webApp.sidebar.untitled')}
                        </h3>
                        <p className="text-sm text-gray-400 mt-1">{conversation.agentName}</p>
                      </div>
                    </div>
                    <div className="flex items-center space-x-2 text-xs text-gray-500 ml-4">
                      <Clock className="w-3 h-3" />
                      <span>{timeAgo(conversation.lastActivity)}</span>
                    </div>
                  </div>

                  {conversation.preview && (
                    <p className="text-sm text-gray-500 line-clamp-2 mb-2 ml-6">
                      {stripPastedTags(conversation.preview)}
                    </p>
                  )}

                  <div className="flex items-center space-x-4 text-xs text-gray-500 ml-6">
                    <div className="flex items-center space-x-1">
                      <MessageSquare className="w-3 h-3" />
                      <span>
                        {t('webApp.sidebar.messageCount', { count: conversation.messageCount })}
                      </span>
                    </div>
                    <div className="flex items-center space-x-1">
                      <Hash className="w-3 h-3" />
                      <span>
                        {t('webApp.sidebar.toolCount', { count: conversation.toolExecutionCount })}
                      </span>
                    </div>
                    {conversation.hasErrors && (
                      <span className="text-red-400">{t('webApp.sidebar.errors')}</span>
                    )}
                    {conversation.hasPendingApproval && (
                      <span className="text-amber-400">{t('webApp.sidebar.pendingApproval')}</span>
                    )}
                    {conversation.isActive && !conversation.hasPendingApproval && (
                      <span className="text-emerald-400">{t('webApp.sidebar.running')}</span>
                    )}
                  </div>
                </button>
              ))}
              {isLoadingMore ? (
                <div className="flex items-center justify-center gap-2 rounded-lg border border-blue-400/10 bg-gray-800/40 px-3 py-2 text-xs text-gray-400">
                  <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                  <span>{t('chat.loadingMore')}</span>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <AnywhereAccessSetupDialog
        isOpen={showAnywhereAccessDialog}
        onClose={() => setShowAnywhereAccessDialog(false)}
        onComplete={() => {
          setShowAnywhereAccessDialog(false);
          void loadConversations(requestedLimit);
        }}
        userEmail={user?.email ?? null}
        screenshotSrc={anywhereAccessScreenshot}
      />
    </>
  );
}
