import { SessionConversation } from '@aglit-ai/types';
import { X, MessageCircle, Wrench, ChevronDown, ChevronUp, Bot, Send, Terminal, Loader2 } from 'lucide-react';
import React, { useState, useRef, useEffect, useCallback } from 'react';
import ReactDOM from 'react-dom';

import MarkdownRenderer from './MarkdownRenderer';
import { Dialog } from './Dialog';
import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';

interface SessionViewerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  session: SessionConversation | null;
  isStreaming?: boolean;
  streamingOutput?: string;
  onAbort?: () => void;
  followUpMessage?: string;
  onFollowUpMessageChange?: (value: string) => void;
  onSendFollowUp?: () => void;
  isSendingFollowUp?: boolean;
  followUpProvider?: 'claude' | 'codex';
  onFollowUpProviderChange?: (provider: 'claude' | 'codex') => void;
  providerOptions?: Array<{ value: 'claude' | 'codex'; label: string }>;
  canSendFollowUp?: boolean;
  followUpHelperText?: string;
  viewMode?: 'full' | 'latest';
}

export function SessionViewerDialog({
  isOpen,
  onClose,
  session,
  isStreaming = false,
  streamingOutput = '',
  onAbort,
  followUpMessage = '',
  onFollowUpMessageChange,
  onSendFollowUp,
  isSendingFollowUp = false,
  followUpProvider,
  onFollowUpProviderChange,
  providerOptions,
  canSendFollowUp = false,
  followUpHelperText,
  viewMode = 'full'
}: SessionViewerDialogProps) {
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [showRawJson, setShowRawJson] = useState<Set<number>>(new Set());
  const [openingTerminalSessionId, setOpeningTerminalSessionId] = useState<string | null>(null);
  const [terminalSessionStatus, setTerminalSessionStatus] = useState<'unknown' | 'checking' | 'available' | 'missing'>('unknown');
  const [sessionClosedDialogOpen, setSessionClosedDialogOpen] = useState(false);
  const [sessionClosedId, setSessionClosedId] = useState<string | null>(null);
  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const wasAtBottomRef = useRef(true);
  const toast = useToast();

  const STATUS_LINE_REGEX = /^\s*\[[^\]]*\]\s*(tokens used:|thinking)/i;

  const filterStatusLines = (value: string): string =>
    value
      .split('\n')
      .filter(line => !STATUS_LINE_REGEX.test(line.trim()))
      .join('\n');

  const sanitizedStreamingOutput = filterStatusLines(streamingOutput);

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

  useEffect(() => {
    if (!session?.messages) {
      setCollapsedMessages({});
      return;
    }

    setCollapsedMessages(prev => {
      const next: Record<string, boolean> = {};
      session.messages.forEach((message, idx) => {
        const timestamp = message.timestamp instanceof Date
          ? message.timestamp.toISOString()
          : String(message.timestamp);
        const key = `${timestamp}-${idx}`;
        const shouldCollapse = message.role === 'assistant'
          && typeof message.content === 'string'
          && message.content.length > 400;
        if (prev.hasOwnProperty(key)) {
          next[key] = prev[key];
        } else {
          next[key] = shouldCollapse;
        }
      });
      return next;
    });
  }, [session?.messages]);

  const toggleMessageCollapsed = useCallback((key: string) => {
    setCollapsedMessages(prev => ({
      ...prev,
      [key]: !prev[key]
    }));
  }, []);

  const formatTimestamp = (date: Date) => {
    return new Date(date).toLocaleString();
  };

  const followUpProviderOptions = providerOptions ?? [
    { value: 'claude' as const, label: 'Claude' },
    { value: 'codex' as const, label: 'Codex' }
  ];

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

  const getTerminalSessionInfo = (execution: any): { sessionId: string; headless?: boolean } | null => {
    if (!execution) return null;

    const metadataCandidates = [
      execution.metadata,
      execution.fullToolData?.metadata,
      execution.fullToolData?.response?._meta,
      execution.fullToolData?.response?.metadata
    ].filter(Boolean);

    for (const candidate of metadataCandidates) {
      const sessionId = candidate?.sessionId || candidate?.session_id || candidate?.terminalSessionId;
      if (sessionId) {
        return {
          sessionId,
          headless: candidate?.isHeadless ?? candidate?.headless
        };
      }
    }

    const fallbackSessionId = execution.arguments?.sessionId || execution.fullToolData?.request?.arguments?.sessionId;
    if (fallbackSessionId) {
      return {
        sessionId: fallbackSessionId,
        headless: execution.metadata?.isHeadless ?? execution.metadata?.headless
      };
    }

    return null;
  };

  const handleOpenTerminalWindow = async (sessionId: string) => {
    if (!sessionId) return;

    try {
      setOpeningTerminalSessionId(sessionId);
      await api.call({
        method: 'POST',
        path: `/terminal/sessions/${sessionId}/open-window`
      });
      toast.success('Terminal window opened');
      setTerminalSessionStatus('available');
    } catch (error: any) {
      const statusCode = error?.status ?? error?.response?.status;

      console.error('[SessionViewerDialog] Failed to open terminal window:', error);

      if (statusCode === 404) {
        setSessionClosedId(sessionId);
        setSessionClosedDialogOpen(true);
        setTerminalSessionStatus('missing');
      } else {
        const message = error?.message || 'Failed to open terminal window';
        toast.error(message);
      }
    } finally {
      setOpeningTerminalSessionId(null);
    }
  };

  const headerTerminalInfo = React.useMemo(() => {
    const toolExecutions = session?.toolExecutions ?? [];

    for (const execution of toolExecutions) {
      const info = getTerminalSessionInfo(execution);
      if (info?.sessionId) {
        return info;
      }
    }

    return null;
  }, [session?.toolExecutions]);

  useEffect(() => {
    let isMounted = true;

    if (!headerTerminalInfo?.sessionId) {
      setTerminalSessionStatus('unknown');
      return () => {
        isMounted = false;
      };
    }

    const sessionId = headerTerminalInfo.sessionId;
    setTerminalSessionStatus('checking');

    (async () => {
      try {
        await api.call({ method: 'GET', path: `/terminal/sessions/${sessionId}` });
        if (isMounted) {
          setTerminalSessionStatus('available');
        }
      } catch (error: any) {
        const statusCode = error?.status ?? error?.response?.status;
        if (isMounted) {
          setTerminalSessionStatus(statusCode === 404 ? 'missing' : 'available');
        }
      }
    })().catch(() => {
      if (isMounted) {
        setTerminalSessionStatus('available');
      }
    });

    return () => {
      isMounted = false;
    };
  }, [headerTerminalInfo?.sessionId]);

  if (!isOpen || !session) {
    return null;
  }

  console.log('[SessionViewerDialog] Building timeline:', {
    messageCount: session?.messages?.length || 0,
    toolExecutionCount: session?.toolExecutions?.length || 0
  });

  if (session?.messages) {
    session.messages.forEach(message => {
      // Add messages without splitting - use truncation UI for long content
      timelineItems.push({
        type: 'message',
        timestamp: new Date(message.timestamp),
        data: message
      });
    });
  }

  if (session?.toolExecutions) {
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

  let filteredTimeline = timelineItems;

  // Always show the full conversation timeline so nothing important is hidden
  filteredTimeline = timelineItems;

  console.log('[SessionViewerDialog] Timeline items:', timelineItems.length, 'filtered:', filteredTimeline.length, 'mode:', viewMode);

  const providerLabel = session.metadata.provider || 'unknown';
  const isCodexProvider = providerLabel.toLowerCase() === 'codex';
  const modelLabel = session.metadata.model ?? 'default';

  const content = (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="relative w-full max-w-4xl max-h-[90vh] m-4 bg-slate-900 rounded-2xl shadow-2xl border border-slate-700 flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-slate-700 flex-shrink-0">
          <div className="flex-1 min-w-0">
            <h2 className="text-xl font-semibold text-white truncate">
              {session.title}
            </h2>
            <div className="mt-1 text-xs text-slate-500 flex flex-wrap items-center gap-2">
              <span className="font-mono text-slate-400">Session ID: {session.id}</span>
              <span>•</span>
              <span>{formatTimestamp(session.startTime)}</span>
            </div>
            <div className="flex items-center gap-3 mt-3 text-sm text-slate-400">
              <span>{session.agentName}</span>
              <span>•</span>
              <span className="capitalize">{providerLabel}</span>
              <span>•</span>
              <span className="capitalize">{modelLabel}</span>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-amber-200/80 max-w-xl">
              Data will be sent to your AI provider. Avoid asking requests that may involve sensitive data unless you&apos;ve explicitly opted out from the provider storing data.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0 ml-4">
            {headerTerminalInfo?.sessionId && terminalSessionStatus !== 'missing' && (
              <button
                type="button"
                onClick={() => handleOpenTerminalWindow(headerTerminalInfo.sessionId)}
                className="inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg border border-purple-500/40 bg-slate-900/70 text-purple-100 hover:border-purple-400/70 hover:text-purple-50 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                disabled={
                  openingTerminalSessionId === headerTerminalInfo.sessionId ||
                  terminalSessionStatus === 'checking'
                }
              >
                {openingTerminalSessionId === headerTerminalInfo.sessionId || terminalSessionStatus === 'checking' ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Terminal size={14} />
                )}
                {terminalSessionStatus === 'checking' ? 'Checking…' : 'View in Terminal'}
              </button>
            )}
            {headerTerminalInfo?.sessionId && terminalSessionStatus === 'missing' && (
              <span className="text-xs text-slate-500 italic">
                Terminal session ended
              </span>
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
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-y-auto p-6"
          style={{
            WebkitOverflowScrolling: 'touch',
            backfaceVisibility: 'hidden',
            transform: 'translateZ(0)',
            willChange: 'transform',
          }}
        >
          {filteredTimeline.length > 0 ? (
            <div className="space-y-4">
              {filteredTimeline.map((item, index) => {
                if (item.type === 'message') {
                  const message = item.data;
                  const isUserMessage = message.role === 'user';
                  const isAssistantMessage = message.role === 'assistant';
                  const timestamp = message.timestamp instanceof Date
                    ? message.timestamp.toISOString()
                    : String(message.timestamp);
                  const messageKey = `${timestamp}-${index}`;
                  const shouldAllowCollapse = Boolean(
                    message.role === 'assistant' &&
                    typeof message.content === 'string' &&
                    message.content.length > 400
                  );
                  const isCollapsed = shouldAllowCollapse && collapsedMessages[messageKey];

                  const renderedContent = typeof message.content === 'string'
                    ? filterStatusLines(message.content)
                    : message.content;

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
                        <div className={`relative ${isCollapsed ? 'max-h-40 overflow-hidden' : ''}`}>
                          <MarkdownRenderer
                            content={renderedContent}
                            className="text-sm text-slate-200 prose prose-invert prose-sm max-w-none"
                            enableBreaks
                          />
                          {isCollapsed && (
                            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-slate-900 via-slate-900/70 to-transparent" />
                          )}
                        </div>
                        {shouldAllowCollapse && (
                          <div className="flex justify-end mt-2">
                            <button
                              type="button"
                              onClick={() => toggleMessageCollapsed(messageKey)}
                              className="text-xs text-blue-300 hover:text-blue-200 transition-colors inline-flex items-center gap-1"
                            >
                              {isCollapsed ? (
                                <>
                                  <ChevronDown size={12} /> Expand
                                </>
                              ) : (
                                <>
                                  <ChevronUp size={12} /> Collapse
                                </>
                              )}
                            </button>
                          </div>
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
                        type="button"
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
                        <div className="mt-2 bg-slate-950/30 p-2 rounded border border-slate-700/50">
                          <MarkdownRenderer
                            content={getResultPreview(execution.result)}
                            className="text-xs text-slate-300 prose prose-invert prose-sm max-w-none"
                            enableBreaks
                          />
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
                                <pre className="text-xs p-3 bg-slate-950/50 rounded overflow-x-auto max-h-60 text-slate-300">
                                  {JSON.stringify(
                                    (execution as any).fullToolData || execution.result,
                                    null,
                                    2
                                  )}
                                </pre>
                              ) : (
                                <div className="text-xs p-3 bg-slate-950/50 rounded max-h-60 overflow-y-auto text-slate-300 prose prose-invert prose-sm max-w-none">
                                  {(() => {
                                    const textContent = getToolResultText(execution.result);
                                    if (textContent) {
                                      return (
                                        <MarkdownRenderer
                                          content={textContent}
                                          className="text-xs text-slate-300 prose prose-invert prose-sm max-w-none"
                                          enableBreaks
                                        />
                                      );
                                    }
                                    return (
                                      <div className="text-slate-500 italic">
                                        No text content available. Toggle to Raw JSON to see the full response.
                                      </div>
                                    );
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
              {isStreaming && (
                <div className="flex justify-start">
                  <div className="max-w-[66%] p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                    <div className="flex items-center gap-2 mb-2">
                      <Bot size={14} className="text-emerald-400" />
                      <span className="text-xs font-semibold uppercase text-emerald-300">
                        {session.agentName}
                      </span>
                      <span className="text-xs text-emerald-200/80">thinking…</span>
                      <span className="flex gap-1 ml-auto">
                        <span className="w-2 h-2 bg-emerald-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }}></span>
                        <span className="w-2 h-2 bg-emerald-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }}></span>
                        <span className="w-2 h-2 bg-emerald-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }}></span>
                      </span>
                    </div>
                    <div
                      ref={node => {
                        if (node) {
                          node.scrollTop = node.scrollHeight;
                        }
                      }}
                      className="text-sm text-emerald-100 bg-slate-950/40 border border-emerald-500/20 rounded-lg p-3 overflow-x-auto overflow-y-auto max-w-none max-h-32"
                    >
                      {sanitizedStreamingOutput.trim() ? (
                        <MarkdownRenderer
                          content={sanitizedStreamingOutput}
                          className="text-sm text-emerald-100 prose prose-invert prose-sm leading-relaxed"
                          enableBreaks
                        />
                      ) : (
                        <div className="text-sm italic text-emerald-200/70">Awaiting response…</div>
                      )}
                    </div>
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

        {onSendFollowUp && onFollowUpMessageChange && (
          <div className="border-t border-slate-700 bg-slate-900/80 p-6 flex-shrink-0 space-y-4">
            {onFollowUpProviderChange && followUpProvider && (
              <div className="flex flex-col gap-2">
                <span className="text-xs font-semibold text-slate-300 uppercase tracking-wide">Provider</span>
                <div className="flex gap-2 flex-wrap">
                  {followUpProviderOptions.map(option => (
                    <button
                      key={option.value}
                      onClick={() => onFollowUpProviderChange(option.value)}
                      className={`px-3 py-2 rounded-lg border text-xs font-semibold transition-colors ${
                        followUpProvider === option.value
                          ? 'border-blue-400/70 bg-blue-500/20 text-blue-100 shadow-[0_0_14px_rgba(59,130,246,0.25)]'
                          : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:border-blue-400/40 hover:text-blue-100'
                      }`}
                      disabled={isSendingFollowUp || isStreaming}
                      type="button"
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="relative">
                <textarea
                  value={followUpMessage}
                  onChange={event => onFollowUpMessageChange(event.target.value)}
                  placeholder="Send a follow-up without leaving this session."
                  className="w-full h-28 pr-12 pl-4 py-3 bg-slate-800/60 border border-slate-600/50 rounded-lg text-slate-200 placeholder-slate-400/60 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
                  disabled={isSendingFollowUp || isStreaming}
                />
                {onAbort ? (
                  <button
                    onClick={onAbort}
                    className="absolute bottom-4 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-red-600 via-rose-500 to-orange-400 text-white shadow-[0_0_20px_rgba(248,113,113,0.35)] hover:shadow-[0_0_35px_rgba(248,113,113,0.55)] transition-all"
                    type="button"
                    aria-label="Terminate request"
                  >
                    <span className="h-3 w-3 rounded-sm bg-white" />
                  </button>
                ) : (
                  <button
                    onClick={onSendFollowUp}
                    disabled={!canSendFollowUp || isSendingFollowUp || isStreaming}
                    className="absolute bottom-4 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 text-white shadow-[0_0_20px_rgba(59,130,246,0.35)] hover:shadow-[0_0_35px_rgba(59,130,246,0.55)] transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                    type="button"
                    aria-label="Send follow-up"
                  >
                    <Send size={16} />
                  </button>
                )}
              </div>
              {followUpHelperText && (
                <p className="text-xs text-slate-400">
                  {followUpHelperText}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {ReactDOM.createPortal(content, document.body)}
      <Dialog
        isOpen={sessionClosedDialogOpen}
        onClose={() => {
          setSessionClosedDialogOpen(false);
          setSessionClosedId(null);
        }}
        title="Terminal Session Ended"
        maxWidth="sm"
      >
        <div className="space-y-4">
          <p className="text-sm text-blue-100/80">
            The terminal session
            {sessionClosedId ? ` “${sessionClosedId}”` : ''} has already closed.
            Start a new command run to open a fresh session.
          </p>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                setSessionClosedDialogOpen(false);
                setSessionClosedId(null);
              }}
              className="px-4 py-2 rounded-lg border border-blue-400/40 text-blue-100 hover:bg-blue-500/20 transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
