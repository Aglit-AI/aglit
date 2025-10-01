import { ConversationSummary } from '@aglit-ai/types';
import { Clock, MessageCircle } from 'lucide-react';
import React from 'react';
import { useSessionHistoryStore } from '../../stores/sessionHistoryStore';

interface RecentConversationsPanelProps {
  collapsed?: boolean;
  onConversationClick?: (conversationId: string, agentId: string) => void;
}

export function RecentConversationsPanel({
  collapsed = false,
  onConversationClick
}: RecentConversationsPanelProps) {
  const {
    summaries,
    loading,
    loadRecentConversations
  } = useSessionHistoryStore();

  // Load conversations on mount
  React.useEffect(() => {
    loadRecentConversations(20);
  }, [loadRecentConversations]);

  const formatRelativeTime = (date: Date) => {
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

  const handleConversationClick = (summary: ConversationSummary) => {
    if (onConversationClick) {
      onConversationClick(summary.id, summary.agentId);
    }
  };

  if (collapsed) {
    return (
      <div className="flex flex-col items-center py-2">
        <div className="rounded-lg p-2 text-slate-300">
          <Clock size={16} />
        </div>
        {summaries.length > 0 && (
          <div className="mt-1 h-1 w-1 rounded-full bg-blue-400"></div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 overflow-hidden relative">
      {/* Header */}
      <div className="px-3 py-2 pb-1 flex-shrink-0">
        <div className="text-xs font-semibold text-slate-400">
          Recents
        </div>
      </div>

      {/* Conversations List */}
      <div className="flex-1 overflow-y-auto px-2 pb-8">
        {loading && summaries.length === 0 ? (
          <div className="py-2 text-center text-xs text-slate-400">Loading...</div>
        ) : summaries.length === 0 ? (
          <div className="py-2 text-center text-xs text-slate-400">
            No recent sessions
          </div>
        ) : (
          <div className="space-y-1">
            {summaries.map((summary) => (
              <button
                key={summary.id}
                onClick={() => handleConversationClick(summary)}
                className="group relative w-full rounded-lg p-2 text-left transition-all hover:bg-slate-900/40"
              >
                <div className="flex flex-col gap-1">
                  <div className="flex items-start gap-2">
                    <MessageCircle size={12} className="mt-0.5 flex-shrink-0 text-slate-400" />
                    <div className="min-w-0 flex-1 truncate text-xs font-medium text-slate-200">
                      {summary.title}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] text-slate-400">
                    <span className="flex-shrink-0">{summary.agentName}</span>
                    <span className="flex-shrink-0">•</span>
                    <span className="flex-shrink-0">{formatRelativeTime(new Date(summary.lastActivity))}</span>
                  </div>
                  {summary.hasErrors && (
                    <div className="text-[10px] text-red-400">Has errors</div>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Bottom fade effect to indicate scrollable content */}
      {summaries.length > 0 && (
        <div
          className="pointer-events-none absolute bottom-0 left-0 right-0 h-14 bg-gradient-to-t from-slate-950/45 via-slate-950/10 to-transparent dark:from-slate-950/55 dark:via-slate-950/18"
        />
      )}
    </div>
  );
}
