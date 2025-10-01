import { SessionConversation } from '@aglit-ai/types';
import { X, MessageCircle, Wrench, ChevronDown, ChevronUp, Bot } from 'lucide-react';
import React, { useState, useRef, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

interface SessionViewerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  session: SessionConversation | null;
  isStreaming?: boolean;
  streamingOutput?: string;
  onAbort?: () => void;
}

export function SessionViewerDialog({
  isOpen,
  onClose,
  session,
  isStreaming = false,
  streamingOutput = '',
  onAbort
}: SessionViewerDialogProps) {
  const [expandedMessages, setExpandedMessages] = useState<Set<number>>(new Set());
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [showRawJson, setShowRawJson] = useState<Set<number>>(new Set());
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const wasAtBottomRef = useRef(true);

  // Track whether the user is near the bottom so we can resume auto-scroll when new content arrives
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      wasAtBottomRef.current = true;
      return undefined;
    }

    const handleScroll = () => {
      const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      wasAtBottomRef.current = distanceFromBottom < 100;
    };

    container.addEventListener('scroll', handleScroll);
    // Initialize tracking state when dialog opens
    handleScroll();

    return () => {
      container.removeEventListener('scroll', handleScroll);
      wasAtBottomRef.current = true;
    };
  }, [isOpen]);

  // Auto-scroll to bottom when messages or tools update (only if user is already at bottom)
  useEffect(() => {
    if (!isOpen || !session || !scrollContainerRef.current) {
      return;
    }

    if (!wasAtBottomRef.current) {
      return;
    }

    const container = scrollContainerRef.current;

    requestAnimationFrame(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
      }
    });
  }, [session?.messages, session?.toolExecutions, streamingOutput, isOpen]);

  // Early return AFTER all hooks
  if (!isOpen || !session) return null;

  const formatTimestamp = (date: Date) => {
    return new Date(date).toLocaleString();
  };

  const providerLabel = session.metadata.provider || 'unknown';
  const isCodexProvider = providerLabel.toLowerCase() === 'codex';
  const modelLabel = session.metadata.model ?? 'default';

  const toggleExpanded = (index: number) => {
    setExpandedMessages(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const toggleToolExpanded = (index: number) => {
    setExpandedTools(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const toggleRawJson = (index: number) => {
    setShowRawJson(prev => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  // Generate a brief preview of tool arguments for inline display
  const getArgsPreview = (args: Record<string, any>): string => {
    if (!args || Object.keys(args).length === 0) return '';

    // Get first 2 meaningful arguments
    const entries = Object.entries(args)
      .filter(([key, value]) => value !== null && value !== undefined)
      .slice(0, 2);

    return entries
      .map(([key, value]) => {
        const strValue = typeof value === 'string' ? value : JSON.stringify(value);
        // Truncate more aggressively to fit timestamp on one line (max 20 chars per value)
        const truncated = strValue.length > 20 ? strValue.substring(0, 20) + '...' : strValue;
        return `${key}: ${truncated}`;
      })
      .join(', ');
  };

  // Extract text content from tool result for markdown rendering
  // Extracts the first text item from MCP format response
  // Handles both streaming format (full response object) and loaded format (content array)
  const getToolResultText = (result: any): string | null => {
    if (!result) return null;
    if (typeof result === 'string') return result;

    // Case 1: Full response object with content array (streaming)
    // Format: { content: [{ type: 'text', text: '...' }], ... }
    if (result.content && Array.isArray(result.content)) {
      const firstTextItem = result.content.find((item: any) => item.type === 'text' && item.text);
      return firstTextItem?.text || null;
    }

    // Case 2: Content array directly (loaded from session history)
    // Format: [{ type: 'text', text: '...' }]
    if (Array.isArray(result)) {
      const firstTextItem = result.find((item: any) => item.type === 'text' && item.text);
      return firstTextItem?.text || null;
    }

    return null;
  };

  // Combine messages and tool executions into a unified timeline
  const timelineItems: Array<{ type: 'message' | 'tool'; timestamp: Date; data: any }> = [];

  console.log('[SessionViewerDialog] Building timeline:', {
    messageCount: session.messages?.length || 0,
    toolExecutionCount: session.toolExecutions?.length || 0
  });

  if (session.messages) {
    session.messages.forEach(message => {
      // Add messages without splitting - use truncation UI for long content
      timelineItems.push({
        type: 'message',
        timestamp: new Date(message.timestamp),
        data: message
      });
    });
  }

  if (session.toolExecutions) {
    console.log('[SessionViewerDialog] Adding tool executions:', session.toolExecutions);
    session.toolExecutions.forEach(execution => {
      timelineItems.push({
        type: 'tool',
        timestamp: new Date(execution.timestamp),
        data: execution
      });
    });
  }

  // Sort by timestamp
  timelineItems.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

  console.log('[SessionViewerDialog] Timeline items:', timelineItems.length);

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
              <span className="capitalize">{providerLabel}</span>
              <span>•</span>
              <span className="capitalize">{modelLabel}</span>
              {session.toolExecutions && session.toolExecutions.length > 0 && (
                <>
                  <span>•</span>
                  <span>{session.toolExecutions.length} tool calls</span>
                </>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0 ml-4">
            {isStreaming && onAbort && (
              <button
                onClick={onAbort}
                className="px-3 py-1.5 rounded-lg bg-red-600/20 hover:bg-red-600/30 text-red-400 border border-red-500/30 hover:border-red-500/50 transition-colors text-sm font-medium"
              >
                Abort
              </button>
            )}
            <button
              onClick={onClose}
              className="p-2 rounded-lg hover:bg-slate-800 transition-colors"
              aria-label="Close"
            >
              <X size={20} className="text-slate-400" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto p-6">
          {timelineItems.length > 0 ? (
            <div className="space-y-4">
              {timelineItems.map((item, index) => {
                if (item.type === 'message') {
                  const message = item.data;
                  const isExpanded = expandedMessages.has(index);
                  const isUserMessage = message.role === 'user';
                  const isAssistantMessage = message.role === 'assistant';

                  // Check if assistant message needs truncation (rough estimate: > 200 chars or 3+ lines)
                  const needsTruncation = isAssistantMessage && message.content.length > 200;

                  return (
                    <div
                      key={`message-${index}`}
                      className={`flex ${isUserMessage ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[66%] p-4 rounded-lg ${
                          isUserMessage
                            ? 'bg-blue-500/10 border border-blue-500/20'
                            : isAssistantMessage
                            ? 'bg-emerald-500/10 border border-emerald-500/20'
                            : 'bg-slate-800/30 border border-slate-700/30'
                        }`}
                      >
                        <div className="flex items-center gap-2 mb-2">
                          {isAssistantMessage ? (
                            <Bot size={14} className="text-emerald-400" />
                          ) : (
                            <MessageCircle size={14} className={
                              isUserMessage ? 'text-blue-400' : 'text-slate-400'
                            } />
                          )}
                          <span className={`text-xs font-semibold uppercase ${
                            isUserMessage ? 'text-blue-300' :
                            isAssistantMessage ? 'text-emerald-300' :
                            'text-slate-300'
                          }`}>
                            {isAssistantMessage ? session.agentName : message.role}
                          </span>
                          <span className="text-xs text-slate-500">
                            {formatTimestamp(message.timestamp)}
                          </span>
                        </div>
                        <div className={`text-sm text-slate-200 prose prose-invert prose-sm max-w-none ${
                          needsTruncation && !isExpanded ? 'line-clamp-3' : ''
                        }`}>
                          <ReactMarkdown remarkPlugins={[remarkBreaks, remarkGfm]}>
                            {message.content}
                          </ReactMarkdown>
                        </div>
                        {needsTruncation && (
                          <button
                            onClick={() => toggleExpanded(index)}
                            className="flex items-center gap-1 mt-2 text-xs text-emerald-400 hover:text-emerald-300 transition-colors"
                          >
                            {isExpanded ? (
                              <>
                                <ChevronUp size={14} />
                                Show less
                              </>
                            ) : (
                              <>
                                <ChevronDown size={14} />
                                Show more
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                } else {
                  const execution = item.data;
                  const isToolExpanded = expandedTools.has(index);
                  const isRawJson = showRawJson.has(index);
                  const argsPreview = getArgsPreview(execution.arguments);

                  // Get result preview for collapsed view
                  const getResultPreview = (result: any): string => {
                    if (!result) return 'No result';
                    const text = getToolResultText(result);
                    if (!text) return 'No text result';
                    return text.length > 150 ? text.substring(0, 150) + '...' : text;
                  };

                  return (
                    <div
                      key={`tool-${index}`}
                      className="max-w-[66%] p-4 rounded-lg bg-purple-500/10 border border-purple-500/20"
                    >
                      <button
                        onClick={() => toggleToolExpanded(index)}
                        className="w-full text-left"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Wrench size={14} className="text-purple-400 flex-shrink-0" />
                          <span className="text-sm font-semibold text-purple-300 flex-shrink-0">
                            {execution.toolName}
                          </span>
                          {argsPreview && (
                            <span className="text-xs text-slate-400 truncate min-w-0">
                              ({argsPreview})
                            </span>
                          )}
                          <span className="text-xs text-slate-500 ml-auto flex-shrink-0">
                            {formatTimestamp(execution.timestamp)}
                          </span>
                          {execution.isError && (
                            <span className="text-xs text-red-400 flex-shrink-0">Error</span>
                          )}
                          {isToolExpanded ? (
                            <ChevronUp size={14} className="text-purple-400 flex-shrink-0" />
                          ) : (
                            <ChevronDown size={14} className="text-purple-400 flex-shrink-0" />
                          )}
                        </div>
                      </button>

                      {/* Result Preview - Collapsed mode */}
                      {!isToolExpanded && execution.result && (
                        <div className="mt-2 text-xs text-slate-400 bg-slate-950/30 p-2 rounded border border-slate-700/50 whitespace-pre-wrap font-mono">
                          {getResultPreview(execution.result)}
                        </div>
                      )}

                      {isToolExpanded && (
                        <div className="space-y-3 mt-3">
                          <div>
                            <div className="text-xs font-semibold text-slate-400 mb-1">Arguments:</div>
                            <pre className="text-xs p-3 bg-slate-950/50 rounded overflow-x-auto text-slate-300">
                              {JSON.stringify(execution.arguments, null, 2)}
                            </pre>
                          </div>
                          {execution.result && (
                            <div>
                              <div className="flex items-center justify-between mb-1">
                                <div className="text-xs font-semibold text-slate-400">Result:</div>
                                <button
                                  onClick={() => toggleRawJson(index)}
                                  className="text-xs text-purple-400 hover:text-purple-300 transition-colors"
                                >
                                  {isRawJson ? 'Show Formatted' : 'Show Raw JSON'}
                                </button>
                              </div>
                              {isRawJson ? (
                                // Show raw JSON when toggle is on
                                // Display full tool data if available, otherwise just the result
                                <pre className="text-xs p-3 bg-slate-950/50 rounded overflow-x-auto max-h-60 text-slate-300">
                                  {JSON.stringify(
                                    (execution as any).fullToolData || execution.result,
                                    null,
                                    2
                                  )}
                                </pre>
                              ) : (
                                // Show formatted markdown view when toggle is off
                                <div className="text-xs p-3 bg-slate-950/50 rounded max-h-60 overflow-y-auto text-slate-300 prose prose-invert prose-sm max-w-none">
                                  {(() => {
                                    const textContent = getToolResultText(execution.result);
                                    if (textContent) {
                                      return (
                                        <ReactMarkdown remarkPlugins={[remarkBreaks, remarkGfm]}>
                                          {textContent}
                                        </ReactMarkdown>
                                      );
                                    } else {
                                      return (
                                        <div className="text-slate-500 italic">
                                          No text content available. Toggle to Raw JSON to see the full response.
                                        </div>
                                      );
                                    }
                                  })()}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                }
              })}

              {/* Thinking indicator while streaming */}
              {isStreaming && !isCodexProvider && (
                <div className="flex justify-start">
                  <div className="max-w-[66%] p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                    {streamingOutput.trim() ? (
                      <>
                        <div className="flex items-center gap-2 mb-2">
                          <Bot size={14} className="text-emerald-400" />
                          <span className="text-xs font-semibold uppercase text-emerald-300">
                            {session.agentName}
                          </span>
                          <div className="flex items-center gap-1 text-xs text-emerald-400">
                            <span className="w-2 h-2 bg-emerald-400 rounded-full animate-pulse"></span>
                            Streaming
                          </div>
                        </div>
                        <pre className="text-xs text-emerald-100 bg-slate-950/40 border border-emerald-500/20 rounded-lg p-3 overflow-x-auto whitespace-pre-wrap font-mono">
                          {streamingOutput}
                        </pre>
                      </>
                    ) : (
                      <div className="flex items-center gap-2">
                        <div className="flex gap-1">
                          <span className="w-2 h-2 bg-emerald-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }}></span>
                          <span className="w-2 h-2 bg-emerald-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }}></span>
                          <span className="w-2 h-2 bg-emerald-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }}></span>
                        </div>
                        <span className="text-sm text-emerald-300">{session.agentName} is thinking...</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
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
          <div className="text-xs text-slate-500 flex items-center gap-2">
            <span>Session ID: {session.id}</span>
            <span>•</span>
            <span>{formatTimestamp(session.startTime)}</span>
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
