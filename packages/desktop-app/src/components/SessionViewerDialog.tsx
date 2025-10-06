import { AgentConfig, SessionConversation } from '@aglit-ai/types';
import { Bot, ChevronDown, ChevronUp, MessageCircle, Send, Wrench, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import { MCPTool } from '../types/toolTypes';
import { BuilderHighlightsPanel, BuilderHighlight } from './BuilderHighlightsPanel';
import { EnhancementSummaryCard } from './EnhancementSummaryCard';
import MarkdownRenderer from './MarkdownRenderer';

export interface ThinkingLogEntry {
  id: string;
  text: string;
  timestamp: Date;
  kind: 'thinking' | 'status';
}

interface SessionViewerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  session: SessionConversation | null;
  isStreaming?: boolean;
  streamingOutput?: string;
  thinkingLog?: ThinkingLogEntry[];
  onAbort?: () => void;
  followUpMessage?: string;
  onFollowUpMessageChange?: (value: string) => void;
  onSendFollowUp?: () => void;
  isSendingFollowUp?: boolean;
  followUpProvider?: 'claude' | 'codex';
  onFollowUpProviderChange?: (provider: 'claude' | 'codex') => void;
  providerOptions?: Array<{ value: 'claude' | 'codex'; label: string }>;
  followUpHelperText?: string;
  viewMode?: 'full' | 'latest';
  examplePhrases?: string[];
  enhancementSummary?: {
    title?: string;
    name: string;
    version?: number | null;
    description?: string | null;
    updatedAt?: string | null;
    recentVersion?: number | null;
    recentUpdateAt?: number | null;
  } | null;
  delegationState?: {
    status: 'running' | 'completed';
    targetAgentName: string;
    targetAgentId?: string;
    delegatedChatId?: string;
    startedAt: Date;
  } | null;
  builderType?: 'agent' | 'tool' | null;
  builderHighlights?: BuilderHighlight[];
  builderSyncing?: boolean;
  onTestTool?: (tool: MCPTool) => void;
  onTestAgent?: (agent: AgentConfig) => void;
  pendingToolApproval?: {
    toolExecutionId: string;
    toolName: string;
    arguments: Record<string, any>;
    timestamp: Date;
  } | null;
  onApproveTool?: (toolExecutionId: string) => Promise<void>;
  onRejectTool?: (toolExecutionId: string) => Promise<void>;
}

export function SessionViewerDialog({
  isOpen,
  onClose,
  session,
  isStreaming = false,
  streamingOutput = '',
  thinkingLog = [],
  onAbort,
  followUpMessage = '',
  onFollowUpMessageChange,
  onSendFollowUp,
  isSendingFollowUp = false,
  followUpProvider,
  onFollowUpProviderChange,
  providerOptions,
  followUpHelperText,
  viewMode = 'full',
  examplePhrases = [],
  enhancementSummary = null,
  delegationState = null,
  builderType = null,
  builderHighlights = [],
  builderSyncing = false,
  onTestTool,
  onTestAgent,
  pendingToolApproval = null,
  onApproveTool,
  onRejectTool
}: SessionViewerDialogProps) {
  const [expandedTools, setExpandedTools] = useState<Set<number>>(new Set());
  const [showRawJson, setShowRawJson] = useState<Set<number>>(new Set());
  const [collapsedMessages, setCollapsedMessages] = useState<Record<string, boolean>>({});
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const wasAtBottomRef = useRef(true);

  const latestAssistantMessage = useMemo(() => {
    if (!session?.messages) {
      return null;
    }
    for (let i = session.messages.length - 1; i >= 0; i -= 1) {
      if (session.messages[i].role === 'assistant') {
        return session.messages[i];
      }
    }
    return null;
  }, [session?.messages]);

  // Extract system prompt from messages to display at top
  const systemPrompt = useMemo(() => {
    if (!session?.messages) {
      console.log('🔍 [SessionViewerDialog] No messages in session');
      return null;
    }
    console.log(`🔍 [SessionViewerDialog] Session has ${session.messages.length} messages`);
    const systemMessage = session.messages.find(msg => msg.role === 'system');
    if (systemMessage) {
      console.log(`✅ [SessionViewerDialog] Found system message: ${systemMessage.content.substring(0, 100)}...`);
    } else {
      console.log('❌ [SessionViewerDialog] No system message found in messages');
      console.log('   Message roles:', session.messages.map(m => m.role).join(', '));
    }
    return systemMessage?.content || null;
  }, [session?.messages]);

  const timelineItems = useMemo(() => {
    if (!isOpen || !session) {
      return [] as Array<{ type: 'message' | 'tool'; timestamp: Date; data: any }>;
    }

    const items: Array<{ type: 'message' | 'tool'; timestamp: Date; data: any }> = [];

    if (session.messages) {
      session.messages.forEach(message => {
        // Skip system messages - they're displayed separately at the top
        if (message.role !== 'system') {
          items.push({ type: 'message', timestamp: new Date(message.timestamp), data: message });
        }
      });
    }

    if (session.toolExecutions) {
      console.log(`🔍 [SessionViewerDialog] Received ${session.toolExecutions.length} tool executions:`, session.toolExecutions);

      // Filter out MCP-captured tool executions (duplicates from Claude Desktop)
      // Only filter for Claude - Codex needs these for display
      const isClaudeProvider = session.metadata?.provider === 'claude';
      const filteredExecutions = session.toolExecutions.filter(execution => {
        const isMCPCapture = execution.metadata?.capturedFromMCPServer === true;
        if (isClaudeProvider && isMCPCapture) {
          console.log(`🔧 [SessionViewerDialog] Hiding MCP-captured duplicate for Claude: ${execution.toolName}`);
          return false;
        }
        return true;
      });

      filteredExecutions.forEach(execution => {
        console.log(`🔧 [SessionViewerDialog] Tool: ${execution.toolName}, args:`, execution.arguments, 'result:', execution.result);
        items.push({ type: 'tool', timestamp: new Date(execution.timestamp), data: execution });
      });

      console.log(`🔧 [SessionViewerDialog] Showing ${filteredExecutions.length}/${session.toolExecutions.length} tools (filtered ${session.toolExecutions.length - filteredExecutions.length} MCP duplicates for ${session.metadata?.provider || 'unknown'})`);
    } else {
      console.log(`⚠️  [SessionViewerDialog] No toolExecutions in session`);
    }

    items.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
    return items;
  }, [isOpen, session]);

  // Track whether the user is near the bottom so we can resume auto-scroll when new content arrives
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      wasAtBottomRef.current = true;
      return undefined;
    }

    const handleScroll = () => {
      const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      wasAtBottomRef.current = distanceFromBottom <= 48;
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

    requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      if (!container || !wasAtBottomRef.current) {
        return;
      }

      const targetScrollTop = container.scrollHeight - container.clientHeight;
      if (Math.abs(container.scrollTop - targetScrollTop) > 1) {
        container.scrollTop = targetScrollTop;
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
        const isAssistant = message.role === 'assistant';
        const content = typeof message.content === 'string' ? message.content : '';
        let shouldCollapseAssistant = isAssistant && content.length > 400;

        if (isAssistant && message === latestAssistantMessage) {
          shouldCollapseAssistant = false;
        }

        const shouldCollapse = shouldCollapseAssistant;

        if (!shouldCollapse) {
          next[key] = false;
        } else if (Object.prototype.hasOwnProperty.call(prev, key)) {
          next[key] = prev[key];
        } else {
          next[key] = true;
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

  const followUpDisabled = isSendingFollowUp || isStreaming || !followUpMessage.trim();

  const handleSendClick = useCallback(() => {
    if (followUpDisabled || !onSendFollowUp) {
      return;
    }
    onSendFollowUp();
  }, [followUpDisabled, onSendFollowUp]);

  // Cycle through example phrases with slower transitions
  const [currentPhraseIndex, setCurrentPhraseIndex] = useState(0);
  const [phraseVisible, setPhraseVisible] = useState(true);

  useEffect(() => {
    if (!examplePhrases || examplePhrases.length <= 1) return;

    const interval = setInterval(() => {
      setPhraseVisible(false);
      setTimeout(() => {
        setCurrentPhraseIndex(prev => (prev + 1) % examplePhrases.length);
        setPhraseVisible(true);
      }, 600);
    }, 8000);

    return () => clearInterval(interval);
  }, [examplePhrases]);

  const placeholderText = useMemo(() => {
    if (examplePhrases && examplePhrases.length > 0) {
      const phrase = examplePhrases[currentPhraseIndex];
      return `Try asking... "${phrase}"`;
    }
    return "Send a follow-up without leaving this session.";
  }, [examplePhrases, currentPhraseIndex]);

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

  if (!isOpen || !session) {
    return null;
  }

  const filteredTimeline = timelineItems;

  const providerLabel = session.metadata.provider || 'unknown';
  const isCodexProvider = providerLabel.toLowerCase() === 'codex';
  const modelLabel = session.metadata.model ?? 'default';

  const content = (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-2 sm:p-4">
      <div className={`relative w-full ${builderType ? 'max-w-6xl' : 'max-w-4xl'} max-h-[95vh] sm:max-h-[90vh] ${builderType ? 'flex flex-col lg:flex-row gap-2 sm:gap-4' : ''}`}>
        {/* Main Dialog */}
        <div className={`bg-slate-900 rounded-2xl shadow-2xl border border-slate-700 flex flex-col overflow-hidden ${builderType ? 'flex-1 min-h-0' : 'w-full max-h-[95vh] sm:max-h-[90vh]'}`}>
        {/* Header */}
        <div className="p-4 sm:p-6 border-b border-slate-700 flex-shrink-0">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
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
            </div>
            <div className="flex w-full flex-col gap-3 lg:w-72 lg:flex-shrink-0 lg:items-end">
              <div className="flex justify-end">
                <button
                  onClick={onClose}
                  className="p-2 rounded-lg hover:bg-slate-800 transition-colors"
                  aria-label="Close"
                >
                  <X size={20} className="text-slate-400" />
                </button>
              </div>
              {enhancementSummary ? (
                <EnhancementSummaryCard
                  title={enhancementSummary.title ?? 'Enhancing Agent'}
                  name={enhancementSummary.name}
                  version={enhancementSummary.version}
                  description={enhancementSummary.description}
                  updatedAt={enhancementSummary.updatedAt}
                  recentVersion={enhancementSummary.recentVersion}
                  recentUpdateAt={enhancementSummary.recentUpdateAt}
                  className="w-full"
                />
              ) : null}
            </div>
          </div>
        </div>

        {/* Content */}
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-y-auto p-4 sm:p-6 min-h-0"
          style={{
            WebkitOverflowScrolling: 'touch',
            backfaceVisibility: 'hidden',
            transform: 'translateZ(0)',
            willChange: 'transform',
          }}
        >
          {/* System Prompt Section - Always show at top if present */}
          {systemPrompt && (
            <div className="flex justify-end mb-4">
              <div className="w-2/3 p-4 rounded-lg bg-slate-700/30 border border-slate-600/40">
                <div className="flex items-center gap-2 mb-2">
                  <MessageCircle size={14} className="text-slate-400" />
                  <span className="text-xs font-semibold uppercase text-slate-300">
                    System Prompt
                  </span>
                </div>
                <div className="text-sm text-slate-200 max-h-[10rem] overflow-y-auto leading-relaxed whitespace-pre-wrap">
                  {systemPrompt}
                </div>
              </div>
            </div>
          )}

          {delegationState && (
            <div className="flex justify-start mb-4">
              <div
                className={`w-2/3 p-4 rounded-lg border flex items-center gap-3 ${
                  delegationState.status === 'running'
                    ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                    : 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200'
                }`}
              >
                <Bot size={16} className={delegationState.status === 'running' ? 'text-amber-300' : 'text-emerald-300'} />
                <div className="flex flex-col">
                  <span className="text-sm font-semibold">
                    {delegationState.status === 'running' ? 'Delegating to' : 'Delegation completed by'} {delegationState.targetAgentName}
                  </span>
                  <span className="text-xs opacity-80">
                    {delegationState.status === 'running'
                      ? 'Awaiting delegated agent results…'
                      : 'Results received. Original agent resuming.'}
                  </span>
                  {delegationState.delegatedChatId && (
                    <span className="text-[11px] opacity-70 font-mono">
                      Chat ID: {delegationState.delegatedChatId}
                    </span>
                  )}
                </div>
                {delegationState.status === 'running' ? (
                  <span className="ml-auto flex gap-1">
                    <span className="w-2 h-2 rounded-full bg-amber-300 animate-ping" />
                    <span className="w-2 h-2 rounded-full bg-amber-300 animate-ping" style={{ animationDelay: '150ms' }} />
                    <span className="w-2 h-2 rounded-full bg-amber-300 animate-ping" style={{ animationDelay: '300ms' }} />
                  </span>
                ) : (
                  <span className="ml-auto text-emerald-300">
                    ✓
                  </span>
                )}
              </div>
            </div>
          )}

          {filteredTimeline.length > 0 ? (
            <div className="space-y-4">

              {filteredTimeline.map((item, index) => {
                if (item.type === 'message') {
                  const message = item.data;
                  const isUserMessage = message.role === 'user';
                  const isAssistantMessage = message.role === 'assistant';
                  const isSystemMessage = message.role === 'system';
                  const timestamp = message.timestamp instanceof Date
                    ? message.timestamp.toISOString()
                    : String(message.timestamp);
                  const messageKey = `${timestamp}-${index}`;
                  const messageText = typeof message.content === 'string'
                    ? message.content
                    : '';
                  const userLines = isUserMessage && typeof messageText === 'string'
                    ? messageText.split(/\r?\n/)
                    : [];
                  const totalUserLines = userLines.length;
                  const shouldCollapseAssistant = isAssistantMessage
                    && typeof messageText === 'string'
                    && messageText.length > 400
                    && message !== latestAssistantMessage;
                  const shouldScrollUser = isUserMessage && totalUserLines > 5;
                  const shouldAllowCollapse = shouldCollapseAssistant;
                  const isCollapsed = shouldAllowCollapse && collapsedMessages[messageKey];
                  const renderedContent = typeof message.content === 'string'
                    ? messageText
                    : message.content;
                  const hiddenUserLineCount = shouldScrollUser ? Math.max(totalUserLines - 5, 0) : 0;
                  const collapseButtonLabel = isCollapsed ? 'Expand' : 'Collapse';
                  const showGradientOverlay = isCollapsed && shouldCollapseAssistant;
                  const collapseButton = shouldAllowCollapse ? (
                    <button
                      type="button"
                      onClick={() => toggleMessageCollapsed(messageKey)}
                      className="text-xs text-blue-300 hover:text-blue-200 transition-colors inline-flex items-center gap-1"
                    >
                      {isCollapsed ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
                      {collapseButtonLabel}
                    </button>
                  ) : null;

                  return (
                    <div
                      key={`message-${index}`}
                      className={(isUserMessage || isSystemMessage) ? 'flex justify-end' : 'flex justify-start'}
                    >
                      <div
                        className={`w-2/3 p-4 rounded-lg ${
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

                        <div
                          className={`relative ${isCollapsed ? 'max-h-40 overflow-hidden' : shouldScrollUser ? 'max-h-40 overflow-y-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent' : ''}`}
                          ref={node => {
                            if (shouldScrollUser && node) {
                              requestAnimationFrame(() => {
                                node.scrollTop = node.scrollHeight;
                              });
                            }
                          }}
                        >
                          <MarkdownRenderer
                            content={renderedContent}
                            className="text-sm text-slate-200 prose prose-invert prose-sm max-w-none"
                            enableBreaks
                          />
                          {showGradientOverlay && (
                            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-slate-900/25 via-slate-900/12 to-transparent" />
                          )}
                          {shouldScrollUser && hiddenUserLineCount > 0 && (
                            <div className="pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-slate-950/80 via-slate-950/45 to-transparent" />
                          )}
                        </div>
                        {shouldAllowCollapse && !shouldScrollUser && collapseButton && (
                          <div className="flex justify-end mt-2">
                            {collapseButton}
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

                  const isPendingApproval = execution.requiresApproval && execution.approvalStatus === 'pending';

                  return (
                    <div key={`tool-${index}`} className="flex justify-start">
                      <div className={`w-2/3 p-4 rounded-lg ${isPendingApproval ? 'bg-amber-500/10 border border-amber-500/40' : 'bg-purple-500/10 border border-purple-500/20'}`}>
                      <button
                        onClick={() => toggleToolExpanded(index)}
                        className="w-full text-left"
                        type="button"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Wrench size={14} className={`${isPendingApproval ? 'text-amber-400' : 'text-purple-400'} flex-shrink-0`} />
                          <span
                            className={`text-sm font-semibold ${isPendingApproval ? 'text-amber-300' : 'text-purple-300'} truncate`}
                            style={{ direction: 'rtl', textAlign: 'left' }}
                            title={execution.toolName}
                          >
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
                          {isPendingApproval && (
                            <span className="text-xs text-amber-400 flex-shrink-0 font-semibold">Awaiting Approval</span>
                          )}
                          {execution.isError && (
                            <span className="text-xs text-red-400 flex-shrink-0">Error</span>
                          )}
                          {isToolExpanded ? (
                            <ChevronUp size={14} className={`${isPendingApproval ? 'text-amber-400' : 'text-purple-400'} flex-shrink-0`} />
                          ) : (
                            <ChevronDown size={14} className={`${isPendingApproval ? 'text-amber-400' : 'text-purple-400'} flex-shrink-0`} />
                          )}
                        </div>
                      </button>

                      {/* Approval UI for pending tools */}
                      {isPendingApproval && onApproveTool && onRejectTool && (
                        <div className="mt-3 flex items-center gap-3 p-3 bg-amber-950/30 rounded border border-amber-500/30">
                          <div className="flex-1">
                            <p className="text-xs text-amber-200 font-semibold mb-1">This tool requires your approval to execute</p>
                            <p className="text-xs text-slate-400">Review the arguments below and choose to approve or reject</p>
                          </div>
                          <div className="flex gap-2">
                            <button
                              onClick={() => onRejectTool(execution.id)}
                              className="px-4 py-2 rounded-lg bg-red-500/20 border border-red-500/40 text-red-200 text-sm font-semibold hover:bg-red-500/30 transition-colors"
                              type="button"
                            >
                              Reject
                            </button>
                            <button
                              onClick={() => onApproveTool(execution.id)}
                              className="px-4 py-2 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-sm font-semibold hover:bg-emerald-500/30 transition-colors"
                              type="button"
                            >
                              Approve
                            </button>
                          </div>
                        </div>
                      )}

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
                          <div className="text-xs text-slate-400 mb-2 font-mono">
                            {execution.toolName}
                          </div>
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
                    </div>
                  );
                }
              })}

              {/* Thinking indicator while streaming */}
              {isStreaming && (
                <div className="flex justify-start">
                  <div className="w-2/3 p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                    <div className="flex items-center gap-2">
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
          <div className="border-t border-slate-700 bg-slate-900/80 p-4 sm:p-6 flex-shrink-0 space-y-4">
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
                  placeholder={placeholderText}
                  className="w-full h-20 sm:h-28 pr-12 pl-4 py-3 bg-slate-800/60 border border-slate-600/50 rounded-lg text-slate-200 placeholder-slate-400/60 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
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
                    onClick={handleSendClick}
                    disabled={followUpDisabled}
                    className={`absolute bottom-4 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 text-white transition-all duration-200 ${
                      followUpDisabled
                        ? 'cursor-not-allowed shadow-[0_0_14px_rgba(59,130,246,0.35)]'
                        : 'shadow-[0_0_28px_rgba(59,130,246,0.55)] hover:shadow-[0_0_45px_rgba(59,130,246,0.8)] ring-2 ring-offset-2 ring-offset-slate-900 ring-sky-300/60'
                    }`}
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

        {/* Builder Panel */}
        {builderType && onTestTool && onTestAgent && (
          <div className="w-full lg:w-[320px] xl:w-[360px] flex-shrink-0 max-h-[40vh] lg:max-h-none overflow-hidden">
            <BuilderHighlightsPanel
              highlights={builderHighlights}
              isLoading={builderSyncing}
              onTestTool={onTestTool}
              onTestAgent={onTestAgent}
              onClose={onClose}
            />
          </div>
        )}
      </div>
    </div>
  );

  return ReactDOM.createPortal(content, document.body);
}
