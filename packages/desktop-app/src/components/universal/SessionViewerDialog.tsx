import { SessionConversation } from '@aglit-ai/types';
import { X, MessageCircle, Wrench } from 'lucide-react';
import React from 'react';

interface SessionViewerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  session: SessionConversation | null;
}

export function SessionViewerDialog({
  isOpen,
  onClose,
  session
}: SessionViewerDialogProps) {
  if (!isOpen || !session) return null;

  const formatTimestamp = (date: Date) => {
    return new Date(date).toLocaleString();
  };

  // Combine messages and tool executions into a unified timeline
  const timelineItems: Array<{ type: 'message' | 'tool'; timestamp: Date; data: any }> = [];

  if (session.messages) {
    session.messages.forEach(message => {
      // Split assistant messages into multiple chunks for readability
      if (message.role === 'assistant' && message.content) {
        // Split by double newlines (paragraph breaks)
        const paragraphs = message.content.split(/\n\n+/).filter(p => p.trim());

        if (paragraphs.length > 1) {
          // Create separate timeline items for each paragraph
          paragraphs.forEach((paragraph, idx) => {
            timelineItems.push({
              type: 'message',
              timestamp: new Date(message.timestamp),
              data: {
                ...message,
                content: paragraph.trim(),
                isChunk: true,
                chunkIndex: idx,
                totalChunks: paragraphs.length
              }
            });
          });
        } else {
          // Single paragraph, don't split
          timelineItems.push({
            type: 'message',
            timestamp: new Date(message.timestamp),
            data: message
          });
        }
      } else {
        // Non-assistant messages or messages without content
        timelineItems.push({
          type: 'message',
          timestamp: new Date(message.timestamp),
          data: message
        });
      }
    });
  }

  if (session.toolExecutions) {
    session.toolExecutions.forEach(execution => {
      timelineItems.push({
        type: 'tool',
        timestamp: new Date(execution.timestamp),
        data: execution
      });
    });
  }

  // Sort by timestamp, then by chunk index for split messages
  timelineItems.sort((a, b) => {
    const timeDiff = a.timestamp.getTime() - b.timestamp.getTime();
    if (timeDiff !== 0) return timeDiff;

    // If same timestamp, sort by chunk index
    const aChunk = a.type === 'message' && a.data.isChunk ? a.data.chunkIndex : 0;
    const bChunk = b.type === 'message' && b.data.isChunk ? b.data.chunkIndex : 0;
    return aChunk - bChunk;
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="relative w-full max-w-4xl max-h-[90vh] m-4 bg-slate-900 rounded-2xl shadow-2xl border border-slate-700 flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-slate-700 flex-shrink-0">
          <div className="flex-1 min-w-0">
            <h2 className="text-xl font-semibold text-white truncate">
              {session.title}
            </h2>
            <div className="flex items-center gap-3 mt-2 text-sm text-slate-400">
              <span>{session.agentName}</span>
              <span>•</span>
              <span>{formatTimestamp(session.startTime)}</span>
              {session.messages && session.messages.length > 0 && (
                <>
                  <span>•</span>
                  <span>{session.messages.length} messages</span>
                </>
              )}
              {session.toolExecutions && session.toolExecutions.length > 0 && (
                <>
                  <span>•</span>
                  <span>{session.toolExecutions.length} tool calls</span>
                </>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="flex-shrink-0 ml-4 p-2 rounded-lg hover:bg-slate-800 transition-colors"
            aria-label="Close"
          >
            <X size={20} className="text-slate-400" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {timelineItems.length > 0 ? (
            <div className="space-y-4">
              {timelineItems.map((item, index) => {
                const prevItem = index > 0 ? timelineItems[index - 1] : null;
                const isConsecutiveChunk =
                  prevItem &&
                  item.type === 'message' &&
                  prevItem.type === 'message' &&
                  item.data.isChunk &&
                  prevItem.data.isChunk &&
                  item.data.role === 'assistant' &&
                  prevItem.data.role === 'assistant' &&
                  item.timestamp.getTime() === prevItem.timestamp.getTime();

                if (item.type === 'message') {
                  const message = item.data;
                  const showHeader = !isConsecutiveChunk;

                  return (
                    <div
                      key={`message-${index}`}
                      className={`p-4 rounded-lg ${
                        message.role === 'user'
                          ? 'bg-blue-500/10 border border-blue-500/20'
                          : message.role === 'assistant'
                          ? 'bg-emerald-500/10 border border-emerald-500/20'
                          : 'bg-slate-800/30 border border-slate-700/30'
                      } ${isConsecutiveChunk ? '-mt-2' : ''}`}
                    >
                      {showHeader && (
                        <div className="flex items-center gap-2 mb-2">
                          <MessageCircle size={14} className={
                            message.role === 'user' ? 'text-blue-400' :
                            message.role === 'assistant' ? 'text-emerald-400' :
                            'text-slate-400'
                          } />
                          <span className={`text-xs font-semibold uppercase ${
                            message.role === 'user' ? 'text-blue-300' :
                            message.role === 'assistant' ? 'text-emerald-300' :
                            'text-slate-300'
                          }`}>
                            {message.role}
                          </span>
                          <span className="text-xs text-slate-500">
                            {formatTimestamp(message.timestamp)}
                          </span>
                        </div>
                      )}
                      <div className="text-sm text-slate-200 whitespace-pre-wrap break-words">
                        {message.content}
                      </div>
                    </div>
                  );
                } else {
                  const execution = item.data;
                  return (
                    <div
                      key={`tool-${index}`}
                      className="p-4 rounded-lg bg-purple-500/10 border border-purple-500/20"
                    >
                      <div className="flex items-center gap-2 mb-3">
                        <Wrench size={14} className="text-purple-400" />
                        <span className="text-sm font-semibold text-purple-300">
                          {execution.toolName}
                        </span>
                        <span className="text-xs text-slate-500">
                          {formatTimestamp(execution.timestamp)}
                        </span>
                        {execution.isError && (
                          <span className="text-xs text-red-400 ml-auto">Error</span>
                        )}
                      </div>
                      <div className="space-y-3">
                        <div>
                          <div className="text-xs font-semibold text-slate-400 mb-1">Arguments:</div>
                          <pre className="text-xs p-3 bg-slate-950/50 rounded overflow-x-auto text-slate-300">
                            {JSON.stringify(execution.arguments, null, 2)}
                          </pre>
                        </div>
                        {execution.result && (
                          <div>
                            <div className="text-xs font-semibold text-slate-400 mb-1">Result:</div>
                            <pre className="text-xs p-3 bg-slate-950/50 rounded overflow-x-auto max-h-60 text-slate-300">
                              {typeof execution.result === 'string'
                                ? execution.result
                                : JSON.stringify(execution.result, null, 2)}
                            </pre>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }
              })}
            </div>
          ) : (
            <div className="text-center py-12 text-slate-400">
              <MessageCircle size={48} className="mx-auto mb-4 opacity-50" />
              <p>No messages or tool executions recorded for this session.</p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between p-6 border-t border-slate-700 flex-shrink-0">
          <div className="text-xs text-slate-500">
            Session ID: {session.id}
          </div>
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-sm font-medium transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
