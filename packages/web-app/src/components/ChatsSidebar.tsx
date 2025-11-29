/**
 * Chats Sidebar - Slide-out panel showing user's conversation history
 * with real-time status indicators for active and pending sessions.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { API_BASE_URL } from '../config';
import { useActiveSessionsStream } from '../hooks/useActiveSessionsStream';
import { buildUserChatPath } from '../utils/chatPaths';
import { getBuilderContextForAgentId, resolveRootAgentContext } from '../utils/rootAgentContext';
import { AlertCircle, AlertTriangle, Clock, Hash, Loader2, MessageSquare, X } from './icons';

interface ConversationSummary {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  preview?: string;
  messageCount: number;
  toolExecutionCount: number;
  lastActivity: Date;
  hasErrors?: boolean;
  hasPendingApproval?: boolean;
}

interface DisplayConversation extends ConversationSummary {
  isActive: boolean;
}

interface ChatsSidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

const CHATS_PAGE_SIZE = 20;
const SCROLL_THRESHOLD_PX = 160;
const ROOT_AGENT_ID = 'root-agent';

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
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState(0);
  const [requestedLimit, setRequestedLimit] = useState(CHATS_PAGE_SIZE);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fetchInFlightRef = useRef(false);

  // Subscribe to active sessions stream for real-time status
  const { sessions: activeSessions } = useActiveSessionsStream({
    agentId: ROOT_AGENT_ID,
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
        const response = await fetch(`${API_BASE_URL}/users/me/chats?limit=${effectiveLimit}`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
          },
          credentials: 'include',
        });

        if (!response.ok) {
          await response.json().catch(() => ({}));
          if (response.status === 401) {
            if (!incremental) {
              setConversations([]);
              setError('You need to sign in to view conversations.');
            }
            return;
          }
          if (response.status === 404) {
            if (!incremental) {
              setConversations([]);
              setError(null);
              setTotalCount(0);
            }
            return;
          }
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data: {
          success?: boolean;
          conversations?: ConversationSummary[];
          totalCount?: number;
        } = await response.json();

        if (data.success === false) {
          if (!incremental) {
            setConversations([]);
            setTotalCount(0);
          }
          return;
        }

        const list = Array.isArray(data.conversations) ? data.conversations : [];
        setConversations(list);
        setRequestedLimit(prev => (prev === effectiveLimit ? prev : effectiveLimit));
        setTotalCount(typeof data.totalCount === 'number' ? data.totalCount : list.length);
      } catch (error) {
        console.error('Failed to load conversations:', error);
        const message = error instanceof Error ? error.message : 'Failed to load conversations';
        if (!incremental) {
          setError(message);
          setConversations([]);
          setTotalCount(0);
        } else {
          setError(prev => prev ?? message);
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
      });
      window.location.assign(builderPath);
      return;
    }

    window.location.assign(buildUserChatPath(conversation.agentId, conversation.id));
  };

  const timeAgo = (date: Date | string) => {
    const now = new Date();
    const lastActivity = new Date(date);
    const diffMs = now.getTime() - lastActivity.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffDays > 0) return `${diffDays}d ago`;
    if (diffHours > 0) return `${diffHours}h ago`;
    if (diffMins > 0) return `${diffMins}m ago`;
    return 'Just now';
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
            <h2 className="text-xl font-bold text-white">Your Conversations</h2>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-800 rounded-lg transition-colors">
            <X className="w-5 h-5 text-gray-400" />
          </button>
        </div>

        {/* Content */}
        <div ref={containerRef} className="flex-1 overflow-y-auto p-6">
          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-8 h-8 animate-spin text-blue-400" />
              <span className="ml-3 text-gray-400">Loading conversations...</span>
            </div>
          ) : error ? (
            <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-6 text-center">
              <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-2" />
              <p className="text-red-400">{error}</p>
              <button
                onClick={() => void loadConversations(requestedLimit)}
                className="mt-4 px-4 py-2 bg-red-600 hover:bg-red-700 rounded-lg text-sm transition-colors"
              >
                Retry
              </button>
            </div>
          ) : displayConversations.length === 0 ? (
            <div className="text-center py-16">
              <MessageSquare className="w-16 h-16 text-gray-600 mx-auto mb-4" />
              <h3 className="text-xl font-semibold text-gray-400 mb-2">No Conversations Found</h3>
              <p className="text-gray-500">Start chatting with agents to see conversations here.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {displayConversations.map(conversation => (
                <button
                  key={conversation.id}
                  onClick={() => handleConversationClick(conversation)}
                  className="w-full text-left p-4 rounded-lg border bg-gray-800/50 border-blue-400/20 hover:border-blue-400/50 hover:bg-gray-800 transition-all"
                >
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
                        <h3 className="font-semibold text-white truncate">{conversation.title}</h3>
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
                      {conversation.preview}
                    </p>
                  )}

                  <div className="flex items-center space-x-4 text-xs text-gray-500 ml-6">
                    <div className="flex items-center space-x-1">
                      <MessageSquare className="w-3 h-3" />
                      <span>{conversation.messageCount} messages</span>
                    </div>
                    <div className="flex items-center space-x-1">
                      <Hash className="w-3 h-3" />
                      <span>{conversation.toolExecutionCount} tools</span>
                    </div>
                    {conversation.hasErrors && <span className="text-red-400">Errors</span>}
                    {conversation.hasPendingApproval && (
                      <span className="text-amber-400">Pending approval</span>
                    )}
                    {conversation.isActive && !conversation.hasPendingApproval && (
                      <span className="text-emerald-400">Running</span>
                    )}
                  </div>
                </button>
              ))}
              {isLoadingMore ? (
                <div className="flex items-center justify-center gap-2 rounded-lg border border-blue-400/10 bg-gray-800/40 px-3 py-2 text-xs text-gray-400">
                  <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                  <span>Loading more conversations…</span>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
