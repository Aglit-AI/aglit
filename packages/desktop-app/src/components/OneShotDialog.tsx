import analyticsService from '@/analytics';

import { useCallback, useEffect, useState } from 'react';
import ReactDOM from 'react-dom';

import { SessionConversation } from '@aglit-ai/types';
import { Sparkles, X } from 'lucide-react';

import api from '../hooks/api';
import { useToast } from '../hooks/useToast';
import { useAgentStore } from '../stores/agentStore';
import { ensureAskPrefix } from '../utils/messagePrefix';
import { SessionViewerDialog } from './SessionViewerDialog';

interface OneShotDialogProps {
  isOpen: boolean;
  onClose: () => void;
  agentId: string;
  provider: 'claude' | 'codex';
  initialMessage?: string;
}

export function OneShotDialog({
  isOpen,
  onClose,
  agentId,
  provider,
  initialMessage,
}: OneShotDialogProps) {
  const [query, setQuery] = useState(initialMessage || '');
  const [loading, setLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [showSessionViewer, setShowSessionViewer] = useState(false);
  const [currentSession, setCurrentSession] = useState<SessionConversation | null>(null);
  const [streamingOutput, setStreamingOutput] = useState<string>('');
  const [abortController, setAbortController] = useState<AbortController | null>(null);

  // Toast notifications
  const { info } = useToast();

  // Get agent name
  const agents = useAgentStore(state => state.agents);
  const agent = agents.find(a => a.id === agentId);
  const agentName = agent?.name || agentId;

  // Reset dialog state when opened or when a new starter message is provided
  useEffect(() => {
    if (!isOpen) return;

    setQuery(initialMessage || '');
    setSessionId(null);
    setCurrentSession(null);
    setShowSessionViewer(false);
    setStreamingOutput('');
    setAbortController(null);
    setLoading(false);
  }, [isOpen, initialMessage]);

  const handleCancel = () => {
    console.log('🛑 [OneShotDialog] Cancelling one-shot execution');

    if (abortController) {
      abortController.abort();
    }

    setAbortController(null);
    setLoading(false);
    setShowSessionViewer(false);
    setSessionId(null);
    setCurrentSession(null);
    setStreamingOutput('');
    info('One-shot execution cancelled');
    onClose();
  };

  const handleExecute = async () => {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) return;

    const prefixedQuery = ensureAskPrefix(agentName, trimmedQuery);

    try {
      setLoading(true);
      setStreamingOutput('');

      // Create abort controller for cancellation
      const controller = new AbortController();
      setAbortController(controller);

      // Track one-shot launch event
      analyticsService.trackEvent('agent_one_shot_launched', {
        agent_id: agentId,
        provider,
        source: 'one_shot_dialog',
        timestamp: Date.now(),
      });

      console.log('🚀 [OneShotDialog] Starting one-shot execution');

      // Initialize a real session via the backend so the ID stays consistent
      let initializedSessionId: string;
      let initializedProvider: 'claude' | 'codex' = provider;
      let initializedModel: string | null = null;

      try {
        const init = await api.call<{
          success: boolean;
          sessionId?: string;
          provider?: string;
          model?: string | null;
        }>({
          method: 'POST',
          path: `/agents/${agentId}/sessions/init`,
          body: {
            provider,
          },
        });

        if (!(init?.success && typeof init.sessionId === 'string' && init.sessionId.trim())) {
          throw new Error('Session initialization failed');
        }

        initializedSessionId = init.sessionId.trim();
        if (init.provider === 'claude' || init.provider === 'codex') {
          initializedProvider = init.provider;
        }
        if (typeof init.model === 'string' && init.model.trim()) {
          initializedModel = init.model.trim();
        }
      } catch (initError) {
        console.error('❌ [OneShotDialog] Failed to initialize session:', initError);
        setLoading(false);
        setAbortController(null);
        alert(
          `Failed to start session: ${initError instanceof Error ? initError.message : 'Unknown error'}`
        );
        return;
      }

      const agent = agents.find(a => a.id === agentId);
      const streamingSession: SessionConversation = {
        id: initializedSessionId,
        agentId,
        agentName: agent?.name || agentId,
        sessionPath: '',
        startTime: new Date(),
        lastActivity: new Date(),
        title: prefixedQuery.substring(0, 60) + (prefixedQuery.length > 60 ? '...' : ''),
        messages: [
          {
            role: 'user',
            content: prefixedQuery,
            timestamp: new Date(),
          },
        ],
        toolExecutions: [],
        metadata: {
          provider: initializedProvider,
          ...(initializedModel ? { model: initializedModel } : {}),
        },
      };

      // Show session viewer immediately with streaming session
      setSessionId(initializedSessionId);
      setCurrentSession(streamingSession);
      setShowSessionViewer(true);

      // Call backend to execute one-shot
      const url = `http://localhost:49117/agents/${agentId}/execute-one-shot`;
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          provider,
          query: prefixedQuery,
          sessionId: initializedSessionId,
        }),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      // Stream the response and update session in real-time
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let completedSessionId: string | null = null;
      let streamingAccumulator = '';

      console.log('📡 [OneShotDialog] Starting to read SSE stream');

      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          console.log('📡 [OneShotDialog] Stream ended');
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const segments = buffer.split('\n\n');
        buffer = segments.pop() || '';

        for (const segment of segments) {
          const trimmedSegment = segment.trim();
          if (!trimmedSegment.startsWith('data: ')) {
            continue;
          }

          const payload = trimmedSegment.slice(6);

          if (!payload) {
            continue;
          }

          try {
            const event = JSON.parse(payload);

            if (event.type === 'output' || event.type === 'error_output') {
              // Append output to streaming display
              const normalizedChunk =
                typeof event.data === 'string'
                  ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
                  : '';
              streamingAccumulator += normalizedChunk;
              setStreamingOutput(streamingAccumulator);

              // Don't add assistant message yet - wait for final session load
              // This prevents timestamp ordering issues with tool executions
              setCurrentSession(prev =>
                prev
                  ? {
                      ...prev,
                      lastActivity: new Date(),
                    }
                  : null
              );
            } else if (event.type === 'tool_start') {
              // Add tool execution to the session (in progress)
              console.log('🔧 [OneShotDialog] Tool execution started:', event.data);
              setCurrentSession(prev =>
                prev
                  ? {
                      ...prev,
                      toolExecutions: [
                        ...(prev.toolExecutions || []),
                        {
                          id: event.data.id,
                          toolName: event.data.toolName,
                          arguments: event.data.arguments,
                          result: null,
                          isError: false,
                          timestamp: new Date(event.data.timestamp),
                          filePath: '',
                          duration: undefined,
                        },
                      ],
                      lastActivity: new Date(),
                    }
                  : null
              );
            } else if (event.type === 'tool_complete') {
              // Update tool execution with result
              console.log('✅ [OneShotDialog] Tool execution completed:', event.data);
              setCurrentSession(prev => {
                if (!prev) return null;
                const toolExecutions = [...(prev.toolExecutions || [])];
                const toolIndex = toolExecutions.findIndex(t => t.id === event.data.id);
                if (toolIndex !== -1) {
                  toolExecutions[toolIndex] = {
                    ...toolExecutions[toolIndex],
                    result: event.data.result,
                    isError: event.data.isError,
                    // Store full tool data (request + response + metadata) for raw JSON view
                    fullToolData: event.data.fullToolData,
                  };
                }
                return {
                  ...prev,
                  toolExecutions,
                  lastActivity: new Date(),
                };
              });
            } else if (event.type === 'complete') {
              completedSessionId = event.sessionId;
              console.log('✅ [OneShotDialog] One-shot execution completed', event);
              if (provider === 'codex') {
                setStreamingOutput('');
              }
            } else if (event.type === 'error') {
              throw new Error(event.error);
            }
          } catch (e) {
            console.warn('⚠️ [OneShotDialog] Failed to parse SSE event:', segment, e);
          }
        }
      }

      console.log('📡 [OneShotDialog] Stream processing complete. Session ID:', completedSessionId);

      // Load and display the full structured session after completion
      if (completedSessionId) {
        console.log('📋 [OneShotDialog] Loading full session:', completedSessionId);
        setSessionId(completedSessionId);

        try {
          // Give the backend a moment to finish writing files
          await new Promise(resolve => setTimeout(resolve, 500));

          const result = await api.call<{
            success: boolean;
            conversation: SessionConversation;
          }>({
            method: 'GET',
            path: `/sessions/${completedSessionId}?agentId=${agentId}`,
          });

          console.log('📋 [OneShotDialog] Session loaded:', result);

          if (result.success && result.conversation) {
            console.log('📋 [OneShotDialog] Updating with full structured session');
            setCurrentSession(result.conversation);
          } else {
            console.warn(
              '⚠️ [OneShotDialog] Failed to load full session, keeping streaming session'
            );
            // Keep the streaming session with output if we can't load the full one
          }
        } catch (loadError) {
          console.error('❌ [OneShotDialog] Error loading full session:', loadError);
          // Keep the streaming session with output
        }
      } else {
        console.warn(
          '⚠️ [OneShotDialog] No completed session ID received, keeping streaming session'
        );
      }
    } catch (error) {
      // Handle abort separately - don't show error for user cancellation
      if (error instanceof Error && error.name === 'AbortError') {
        console.log('🛑 [OneShotDialog] Request aborted by user');
        return;
      }

      console.error('❌ [OneShotDialog] Failed to execute one-shot:', error);
      alert(`Error: ${error instanceof Error ? error.message : 'Unknown error occurred'}`);
      // Close the session viewer on error
      setShowSessionViewer(false);
      setCurrentSession(null);
    } finally {
      setLoading(false);
      setAbortController(null);
      setStreamingOutput('');
      setQuery(''); // Clear input after execution
    }
  };

  const handleClose = useCallback(() => {
    if (!showSessionViewer) {
      setQuery('');
      setSessionId(null);
      setCurrentSession(null);
      onClose();
    }
  }, [onClose, showSessionViewer]);

  useEffect(() => {
    if (!isOpen) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleClose();
      }
    };

    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen, handleClose]);

  if (!isOpen) return null;

  // Render session viewer separately if it's showing
  if (showSessionViewer && currentSession) {
    return ReactDOM.createPortal(
      <SessionViewerDialog
        isOpen={showSessionViewer}
        onClose={() => {
          setShowSessionViewer(false);
          setCurrentSession(null);
          setSessionId(null);
          setStreamingOutput('');
          setQuery('');
          onClose();
        }}
        session={currentSession}
        isStreaming={loading}
        streamingOutput={streamingOutput}
        onAbort={loading ? handleCancel : undefined}
      />,
      document.body
    );
  }

  const dialogContent = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up"
      onClick={event => {
        if (event.target === event.currentTarget) {
          handleClose();
        }
      }}
    >
      <div
        className="relative w-full max-w-2xl bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-8 py-4 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20">
          <div className="flex items-center gap-3">
            <Sparkles className="h-5 w-5 text-cyan-300" />
            <h2 className="text-xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
              One-shot: {agentName}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300"
          >
            <X className="h-5 w-5 text-blue-300" />
          </button>
        </div>

        {/* Input Area */}
        {!loading && (
          <div className="p-8">
            <div className="w-full space-y-4">
              <div>
                <label className="block text-sm font-semibold text-blue-200 mb-2">
                  What do you want the agent to do?
                </label>
                <p className="text-xs text-blue-300/60 mb-3">
                  One-shot mode automatically approves all tool use without confirmation. Only use
                  this for agents that do not have access to sensitive info or powerful tools.
                </p>
              </div>
              <textarea
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    handleExecute();
                  }
                }}
                className="w-full h-32 px-4 py-3 bg-slate-800/50 border border-blue-400/30 rounded-lg text-blue-100 placeholder-blue-300/40 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
                placeholder="Example: Analyze the current page and tell me the top 3 headlines..."
                disabled={loading}
                autoFocus
              />
              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={handleExecute}
                  disabled={!query.trim() || loading}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
                  <span>Execute</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Loading indicator */}
        {loading && (
          <div className="flex-1 flex flex-col items-center justify-center p-8">
            <div className="text-center">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-400 mx-auto mb-4"></div>
              <p className="text-blue-300">Executing one-shot command...</p>
              <p className="text-blue-300/60 text-sm mt-2">This may take a moment</p>
              <button
                type="button"
                onClick={handleCancel}
                className="mt-6 px-6 py-2 rounded-lg bg-red-600/20 hover:bg-red-600/30 text-red-400 border border-red-500/30 hover:border-red-500/50 transition-colors duration-200"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return ReactDOM.createPortal(dialogContent, document.body);
}
