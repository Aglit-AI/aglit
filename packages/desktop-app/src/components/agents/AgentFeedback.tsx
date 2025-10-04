import React, { useMemo, useState } from 'react';

import { MessageSquare, ChevronLeft, ChevronRight } from 'lucide-react';

import { Agent } from '../../stores/agentStore';
import { useChatStateStore } from '../../stores/chatStateStore';

interface AgentFeedbackProps {
  agent: Agent;
}

interface FeedbackEntry {
  id: string;
  summary: string;
  feedback: string;
  timestamp: string;
  sessionId?: string;
  toolId?: string;
}

export function AgentFeedback({ agent }: AgentFeedbackProps) {
  const chats = useChatStateStore(state => state.chats);

  // Feedback pagination state
  const [feedbackPage, setFeedbackPage] = useState(1);
  const [feedbackPageSize] = useState(10);

  const feedbackEntries = useMemo(() => {
    if (!agent?.id) return [] as FeedbackEntry[];

    const entries: FeedbackEntry[] = [];

    chats
      .filter(chat => {
        // Check if chat has agentId field, or if any message points to this agent
        return chat.agentId === agent.id || chat.messages?.some(msg => msg?.to?.id === agent.id);
      })
      .forEach(chat => {
        chat.messages?.forEach((message: any, index: number) => {
          if (!message || message.type !== 'tool' || !message.isHiddenFromUser) return;
          if (!message.content || typeof message.content !== 'string') return;

          try {
            const parsed = JSON.parse(message.content);

            // Only process submit_feedback tool
            if (parsed?.toolName !== 'submit_feedback') return;

            const feedbackData = parsed?._meta?.feedback;
            if (!feedbackData || typeof feedbackData !== 'object') return;

            entries.push({
              id: `${message.id ?? index}-${feedbackData.timestamp}`,
              summary: typeof feedbackData.summary === 'string' ? feedbackData.summary : 'No summary',
              feedback: typeof feedbackData.feedback === 'string' ? feedbackData.feedback : '',
              timestamp: feedbackData.timestamp || message.timestamp || message.createdAt || new Date().toISOString(),
              sessionId: feedbackData.sessionId,
              toolId: feedbackData.toolId,
            });
          } catch (error) {
            console.warn('Failed to parse feedback entry from tool message:', error);
          }
        });
      });

    // Sort by most recent first
    entries.sort((a, b) => {
      const dateA = new Date(a.timestamp).getTime();
      const dateB = new Date(b.timestamp).getTime();
      return dateB - dateA;
    });

    console.log(
      `AgentFeedback: Found ${entries.length} feedback entries for agent ${agent.id}`
    );

    return entries;
  }, [agent?.id, chats]);

  // Paginated feedback data
  const paginatedFeedback = useMemo(() => {
    const startIndex = (feedbackPage - 1) * feedbackPageSize;
    const endIndex = startIndex + feedbackPageSize;
    return feedbackEntries.slice(startIndex, endIndex);
  }, [feedbackEntries, feedbackPage, feedbackPageSize]);

  const totalPages = Math.ceil(feedbackEntries.length / feedbackPageSize);

  if (feedbackEntries.length === 0) {
    return (
      <div className="p-8 space-y-6 h-full overflow-y-auto">
        <div className="text-center py-12">
          <MessageSquare className="mx-auto h-16 w-16 text-neutral-400 dark:text-neutral-500 mb-4" />
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
            No Feedback Yet
          </h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 max-w-md mx-auto">
            When this agent submits feedback about conversations or tools, you&apos;ll see it here.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-8 space-y-6 h-full overflow-y-auto">
      <div className="border border-neutral-200 dark:border-neutral-700 rounded-xl bg-white dark:bg-neutral-900/40 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-neutral-200 dark:border-neutral-800">
          <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            Agent Feedback
          </h3>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Feedback submitted by {agent.name} to help improve the system
          </p>
        </div>
        <div>
          <table className="min-w-full text-sm">
            <thead className="bg-neutral-50 dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 text-xs uppercase">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">Summary</th>
                <th className="px-4 py-3 text-left font-semibold">Feedback</th>
                <th className="px-4 py-3 text-left font-semibold">Session</th>
                <th className="px-4 py-3 text-left font-semibold">Tool</th>
                <th className="px-4 py-3 text-left font-semibold">Submitted</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
              {paginatedFeedback.map((entry) => (
                <tr key={entry.id} className="bg-white dark:bg-neutral-900/30">
                  <td className="px-4 py-3 align-top">
                    <div className="text-xs text-neutral-700 dark:text-neutral-300">
                      {entry.summary}
                    </div>
                  </td>
                  <td className="px-4 py-3 align-top text-neutral-700 dark:text-neutral-200 text-xs max-w-md">
                    {entry.feedback ? (
                      <div className="line-clamp-3">{entry.feedback}</div>
                    ) : (
                      <span className="text-xs text-neutral-500">No feedback provided</span>
                    )}
                  </td>
                  <td className="px-4 py-3 align-top text-neutral-600 dark:text-neutral-400 text-xs font-mono">
                    {entry.sessionId ? (
                      <span className="truncate block max-w-[120px]" title={entry.sessionId}>
                        {entry.sessionId.slice(0, 12)}...
                      </span>
                    ) : (
                      '-'
                    )}
                  </td>
                  <td className="px-4 py-3 align-top text-neutral-600 dark:text-neutral-400 text-xs">
                    {entry.toolId || '-'}
                  </td>
                  <td className="px-4 py-3 align-top text-neutral-600 dark:text-neutral-400 text-xs">
                    {new Date(entry.timestamp).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination controls */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-6 py-3 border-t border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900/20">
            <div className="text-xs text-neutral-600 dark:text-neutral-400">
              Showing {(feedbackPage - 1) * feedbackPageSize + 1} to{' '}
              {Math.min(feedbackPage * feedbackPageSize, feedbackEntries.length)} of{' '}
              {feedbackEntries.length} feedback entries
            </div>
            <div className="flex items-center space-x-2">
              <button
                onClick={() => setFeedbackPage(prev => Math.max(1, prev - 1))}
                disabled={feedbackPage === 1}
                className="p-1 rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-50 dark:hover:bg-neutral-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="text-xs text-neutral-600 dark:text-neutral-400">
                {feedbackPage} of {totalPages}
              </span>
              <button
                onClick={() => setFeedbackPage(prev => Math.min(totalPages, prev + 1))}
                disabled={feedbackPage === totalPages}
                className="p-1 rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-50 dark:hover:bg-neutral-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
