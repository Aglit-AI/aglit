import analyticsService from '@/analytics';
import { SessionConversation } from '@aglit-ai/types';
import { Send } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';
import { useAgentStore } from '../../stores/agentStore';
import { ensureAskPrefix } from '../../utils/messagePrefix';
import { SessionViewerDialog } from './SessionViewerDialog';
import { Dialog } from './Dialog';

type Provider = 'claude' | 'codex';

interface AgentSessionDialogProps {
  isOpen: boolean;
  onClose: () => void;
  agentId: string;
  provider: Provider;
  initialMessage?: string;
}

export function AgentSessionDialog({
  isOpen,
  onClose,
  agentId,
  provider,
  initialMessage
}: AgentSessionDialogProps) {
  const [message, setMessage] = useState(initialMessage || '');
  const [selectedProvider, setSelectedProvider] = useState<Provider>(provider);
  const [loading, setLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [showSessionViewer, setShowSessionViewer] = useState(false);
  const [currentSession, setCurrentSession] = useState<SessionConversation | null>(null);
  const [streamingOutput, setStreamingOutput] = useState('');
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  const pendingInitialMessageRef = useRef<string | null>(null);
  const [initialPreview, setInitialPreview] = useState<string | null>(null);

  const { info } = useToast();
  const agents = useAgentStore(state => state.agents);
  const agent = agents.find(a => a.id === agentId);
  const agentName = agent?.name || agentId;

  useEffect(() => {
    if (!isOpen) return;

    setMessage('');
    setSelectedProvider(provider);
    setSessionId(null);
    setCurrentSession(null);
    setShowSessionViewer(false);
    setStreamingOutput('');
    setAbortController(null);
    setLoading(false);
    const trimmedInitial = initialMessage?.trim() ?? '';
    if (trimmedInitial) {
      pendingInitialMessageRef.current = initialMessage;
      setInitialPreview(initialMessage);
    } else {
      pendingInitialMessageRef.current = null;
      setInitialPreview(null);
    }
  }, [isOpen, provider, initialMessage]);

  const resetAndClose = useCallback(() => {
    setMessage('');
    setSessionId(null);
    setCurrentSession(null);
    setShowSessionViewer(false);
    setStreamingOutput('');
    setAbortController(null);
    setLoading(false);
    onClose();
  }, [onClose]);

  const handleCancel = useCallback(() => {
    console.log('🛑 [AgentSessionDialog] Cancelling active request');

    if (abortController) {
      abortController.abort();
    }

    setAbortController(null);
    setLoading(false);
    setStreamingOutput('');
    info('Session request cancelled');
  }, [abortController, info]);

  const executeMessage = useCallback(async (overrideMessage?: string) => {
    let sourceMessage = overrideMessage ?? message;
    if (!overrideMessage) {
      const trimmedInput = sourceMessage.trim();
      if (!trimmedInput && pendingInitialMessageRef.current) {
        sourceMessage = pendingInitialMessageRef.current;
      }
    }

    const trimmedMessage = sourceMessage.trim();
    if (!trimmedMessage) return;

    setMessage('');
    if (!overrideMessage) {
      pendingInitialMessageRef.current = null;
      setInitialPreview(null);
    }
    const prefixedMessage = ensureAskPrefix(agentName, trimmedMessage);
    const providerForRequest = selectedProvider;
    const existingSessionId = sessionId;
    const effectiveSessionId = existingSessionId || crypto.randomUUID();

    try {
      setLoading(true);
      setStreamingOutput('');

      const controller = new AbortController();
      setAbortController(controller);

      analyticsService.trackEvent('agent_one_shot_launched', {
        agent_id: agentId,
        provider: providerForRequest,
        source: existingSessionId ? 'agent_session_dialog_follow_up' : 'agent_session_dialog',
        timestamp: Date.now(),
        session_id: effectiveSessionId
      });

      console.log('🚀 [AgentSessionDialog] Sending message', {
        agentId,
        provider: providerForRequest,
        sessionId: effectiveSessionId
      });

      const baseSession: SessionConversation = currentSession
        ? {
            ...currentSession,
            id: currentSession.id || effectiveSessionId,
            lastActivity: new Date(),
            metadata: {
              ...currentSession.metadata,
              provider: providerForRequest
            },
            messages: [
              ...(currentSession.messages || []),
              {
                role: 'user',
                content: prefixedMessage,
                timestamp: new Date()
              }
            ],
            toolExecutions: currentSession.toolExecutions ? [...currentSession.toolExecutions] : []
          }
        : {
            id: effectiveSessionId,
            agentId,
            agentName,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: prefixedMessage.substring(0, 60) + (prefixedMessage.length > 60 ? '...' : ''),
            messages: [
              {
                role: 'user',
                content: prefixedMessage,
                timestamp: new Date()
              }
            ],
            toolExecutions: [],
            metadata: {
              provider: providerForRequest
            }
          };

      setSessionId(effectiveSessionId);
      setCurrentSession(baseSession);
      setShowSessionViewer(true);

      const url = `http://localhost:49117/agents/${agentId}/execute-one-shot`;
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          provider: providerForRequest,
          query: prefixedMessage,
          sessionId: effectiveSessionId
        }),
        signal: controller.signal
      });

      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamedSessionId: string | null = null;
      let streamingAccumulator = '';

      console.log('📡 [AgentSessionDialog] Reading SSE stream');

      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          console.log('📡 [AgentSessionDialog] Stream ended');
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
              const chunk = typeof event.data === 'string'
                ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
                : '';
              streamingAccumulator += chunk;
              setStreamingOutput(streamingAccumulator);
              setCurrentSession(prev => prev
                ? {
                    ...prev,
                    lastActivity: new Date()
                  }
                : prev);
            } else if (event.type === 'tool_start') {
              console.log('🔧 [AgentSessionDialog] Tool execution started:', event.data);
              setCurrentSession(prev => {
                if (!prev) return prev;

                const toolExecutions = prev.toolExecutions ? [...prev.toolExecutions] : [];
                const alreadyTracked = toolExecutions.some(tool => tool.id === event.data.id);

                if (!alreadyTracked) {
                  toolExecutions.push({
                    id: event.data.id,
                    toolName: event.data.toolName,
                    arguments: event.data.arguments,
                    result: null,
                    isError: false,
                    timestamp: new Date(event.data.timestamp),
                    filePath: '',
                    duration: undefined
                  });
                }

                return {
                  ...prev,
                  toolExecutions,
                  lastActivity: new Date()
                };
              });
            } else if (event.type === 'tool_complete') {
              console.log('✅ [AgentSessionDialog] Tool execution completed:', event.data);
              setCurrentSession(prev => {
                if (!prev) return prev;
                const toolExecutions = prev.toolExecutions ? [...prev.toolExecutions] : [];
                const index = toolExecutions.findIndex(tool => tool.id === event.data.id);

                if (index !== -1) {
                  toolExecutions[index] = {
                    ...toolExecutions[index],
                    result: event.data.result,
                    isError: event.data.isError,
                    fullToolData: event.data.fullToolData
                  } as any;
                } else {
                  toolExecutions.push({
                    id: event.data.id,
                    toolName: event.data.toolName,
                    arguments: event.data.arguments,
                    result: event.data.result,
                    isError: event.data.isError,
                    timestamp: new Date(event.data.timestamp),
                    filePath: '',
                    duration: undefined,
                    fullToolData: event.data.fullToolData
                  } as any);
                }

                return {
                  ...prev,
                  toolExecutions,
                  lastActivity: new Date()
                };
              });
            } else if (event.type === 'complete') {
              streamedSessionId = event.sessionId;
              console.log('✅ [AgentSessionDialog] Session completed', event);
              if (providerForRequest === 'codex') {
                setStreamingOutput('');
              }
            } else if (event.type === 'error') {
              throw new Error(event.error);
            }
          } catch (error) {
            console.warn('⚠️ [AgentSessionDialog] Failed to parse SSE event:', segment, error);
          }
        }
      }

      const finalSessionId = streamedSessionId || effectiveSessionId;
      setSessionId(finalSessionId);

      try {
        await new Promise(resolve => setTimeout(resolve, 500));
        const result = await api.call<{
          success: boolean;
          conversation: SessionConversation;
        }>({
          method: 'GET',
          path: `/session-history/session/${finalSessionId}?agentId=${agentId}`
        });

        if (result.success && result.conversation) {
          setCurrentSession(result.conversation);
        } else {
          console.warn('⚠️ [AgentSessionDialog] Session reload failed, keeping streaming data');
        }
      } catch (loadError) {
        console.error('❌ [AgentSessionDialog] Error loading session transcript:', loadError);
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        console.log('🛑 [AgentSessionDialog] Request aborted by user');
        return;
      }

      console.error('❌ [AgentSessionDialog] Failed to execute message:', error);
      alert(`Error: ${error instanceof Error ? error.message : 'Unknown error occurred'}`);
    } finally {
      setLoading(false);
      setAbortController(null);
      setStreamingOutput('');
      setMessage('');
    }
  }, [agentId, agentName, currentSession, message, selectedProvider, sessionId]);

  const handleClose = useCallback(() => {
    if (loading) {
      handleCancel();
    }

    resetAndClose();
  }, [handleCancel, loading, resetAndClose]);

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

  if (showSessionViewer && currentSession) {
    return (
      <SessionViewerDialog
        isOpen={showSessionViewer}
        onClose={resetAndClose}
        session={currentSession}
        isStreaming={loading}
        streamingOutput={streamingOutput}
        onAbort={loading ? handleCancel : undefined}
        followUpMessage={message}
        onFollowUpMessageChange={setMessage}
        onSendFollowUp={executeMessage}
        isSendingFollowUp={loading}
        followUpProvider={selectedProvider}
        canSendFollowUp={Boolean(message.trim()) && !loading}
      />
    );
  }

  return (
    <Dialog
      isOpen
      onClose={handleClose}
      title={`Launch Session: ${agentName}`}
      maxWidth="3xl"
      showCloseButton={!loading}
    >
      <div className="space-y-6">
        <div className="space-y-2">
          <h3 className="text-lg font-semibold text-blue-100">What should {agentName} work on?</h3>
          <p className="text-sm text-blue-200/70 leading-relaxed">
            Describe the task to start a new session. You can send follow-ups later without leaving this dialog, and reuse the same session ID across Codex and Claude.
          </p>
        </div>

        {initialPreview && (
          <div className="rounded-lg border border-blue-400/20 bg-slate-800/40 px-4 py-3 text-sm text-blue-100 whitespace-pre-wrap">
            {initialPreview}
          </div>
        )}

        <div>
          <textarea
            value={message}
            onChange={event => setMessage(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                executeMessage();
              }
            }}
            placeholder="Example: Create a summary of the latest commits and propose follow-up tasks."
            className="w-full h-40 px-4 py-3 bg-slate-800/60 border border-blue-400/30 rounded-lg text-blue-100 placeholder-blue-300/40 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
            disabled={loading}
          />
          <p className="mt-2 text-xs text-blue-200/50">
            Press Cmd+Enter / Ctrl+Enter to launch immediately.
          </p>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-blue-400/20 pt-6">
          <button
            type="button"
            onClick={handleClose}
            className="px-6 py-3 rounded-lg text-slate-300 hover:bg-slate-800/50 transition-colors duration-300 disabled:opacity-50"
            disabled={loading}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={executeMessage}
            disabled={loading || !message.trim()}
            className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? (
              <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            <span>{loading ? `${agentName} is thinking...` : 'Launch'}</span>
          </button>
        </div>
      </div>
    </Dialog>
  );
}
