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
  autoLaunch?: boolean;
  onAutoLaunchComplete?: () => void;
}

export function AgentSessionDialog({
  isOpen,
  onClose,
  agentId,
  provider,
  initialMessage,
  autoLaunch = false,
  onAutoLaunchComplete
}: AgentSessionDialogProps) {
  const [message, setMessage] = useState(initialMessage || '');
  const [selectedProvider, setSelectedProvider] = useState<Provider>(provider);
  const [loading, setLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [showSessionViewer, setShowSessionViewer] = useState(false);
  const [currentSession, setCurrentSession] = useState<SessionConversation | null>(null);
  const [streamingOutput, setStreamingOutput] = useState('');
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  const [activeStreamId, setActiveStreamId] = useState<string | null>(null);
  const streamCleanupRef = useRef<(() => void) | null>(null);
  const cancelRequestedRef = useRef(false);
  const codexStreamBufferRef = useRef('');
  const autoLaunchTriggeredRef = useRef(false);

  const { info } = useToast();
  const agents = useAgentStore(state => state.agents);
  const agent = agents.find(a => a.id === agentId);
  const agentName = agent?.name || agentId;

  const STATUS_LINE_REGEX = /^\s*\[[^\]]*\]\s*(tokens used:|thinking)/i;

  const filterStatusLines = (value: string): string =>
    value
      .split('\n')
      .filter(line => !STATUS_LINE_REGEX.test(line.trim()))
      .join('\n');

  useEffect(() => {
    autoLaunchTriggeredRef.current = false;
    if (!isOpen) return;

    if (streamCleanupRef.current) {
      streamCleanupRef.current();
      streamCleanupRef.current = null;
    }
    setActiveStreamId(null);
    cancelRequestedRef.current = false;
    codexStreamBufferRef.current = '';

    const normalizedInitial = typeof initialMessage === 'string' ? initialMessage : '';

    setMessage(normalizedInitial);
    setSelectedProvider(provider);
    setSessionId(null);
    setCurrentSession(null);
    setShowSessionViewer(false);
    setStreamingOutput('');
    setAbortController(null);
    setLoading(false);
  }, [isOpen, provider, initialMessage]);

  const resetAndClose = useCallback(() => {
    if (streamCleanupRef.current) {
      streamCleanupRef.current();
      streamCleanupRef.current = null;
    }
    if (activeStreamId && window.electronAPI?.agentSessions) {
      window.electronAPI.agentSessions.removeExecuteOneShotListeners(activeStreamId);
    }
    setActiveStreamId(null);

    setMessage('');
    setSessionId(null);
    setCurrentSession(null);
    setShowSessionViewer(false);
    setStreamingOutput('');
    setAbortController(null);
    setLoading(false);
    onClose();
  }, [activeStreamId, onClose]);

  const handleCancel = useCallback(() => {
    console.log('🛑 [AgentSessionDialog] Cancelling active request');

    cancelRequestedRef.current = true;

    if (abortController) {
      abortController.abort();
    }

    if (activeStreamId && window.electronAPI?.agentSessions) {
      window.electronAPI.agentSessions.cancelExecuteOneShot(activeStreamId);
      window.electronAPI.agentSessions.removeExecuteOneShotListeners(activeStreamId);
    }

    if (streamCleanupRef.current) {
      streamCleanupRef.current();
      streamCleanupRef.current = null;
    }

    setActiveStreamId(null);

    setAbortController(null);
    setLoading(false);
    setStreamingOutput('');
    info('Session request cancelled');
  }, [abortController, activeStreamId, info]);

  const executeMessage = useCallback(async (overrideMessage?: string) => {
    const sourceMessage = typeof overrideMessage === 'string' ? overrideMessage : message;
    const trimmedMessage = sourceMessage.trim();
    if (!trimmedMessage) return;

    if (!overrideMessage) {
      setMessage('');
    }
    const isFollowUp = Boolean(sessionId);
    const messageContent = isFollowUp
      ? trimmedMessage
      : ensureAskPrefix(agentName, trimmedMessage);
    const metadataProvider = currentSession?.metadata?.provider;
    const providerForRequest = metadataProvider === 'claude' || metadataProvider === 'codex'
      ? metadataProvider
      : selectedProvider;
    const metadataModel = typeof currentSession?.metadata?.model === 'string'
      ? currentSession.metadata.model
      : undefined;
    const modelForRequest = metadataModel;
    const existingSessionId = sessionId;
    const effectiveSessionId = existingSessionId || crypto.randomUUID();

    try {
      if (streamCleanupRef.current) {
        streamCleanupRef.current();
        streamCleanupRef.current = null;
      }

      cancelRequestedRef.current = false;

      setLoading(true);
      setStreamingOutput('');
      setAbortController(null);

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
              provider: providerForRequest,
              ...(modelForRequest ? { model: modelForRequest } : {})
            },
            messages: [
              ...(currentSession.messages || []),
              {
                role: 'user',
                content: messageContent,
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
            title: messageContent.substring(0, 60) + (messageContent.length > 60 ? '...' : ''),
            messages: [
              {
                role: 'user',
                content: messageContent,
                timestamp: new Date()
              }
            ],
            toolExecutions: [],
            metadata: {
              provider: providerForRequest,
              ...(modelForRequest ? { model: modelForRequest } : {})
            }
          };

      setSessionId(effectiveSessionId);
      setCurrentSession(baseSession);
      setShowSessionViewer(true);
      let streamedSessionId: string | null = null;
      let streamingAccumulator = '';
      let streamError: Error | null = null;
      const suppressStreamingOutput = false;

      const processEvent = (event: any, { throwOnError }: { throwOnError: boolean }) => {
        if (!event || typeof event !== 'object') {
          return;
        }

        if (event.type === 'output' || event.type === 'error_output') {
          const rawChunk = typeof event.data === 'string'
            ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
            : '';

          const sanitizedChunkBase = filterStatusLines(rawChunk);
          const sanitizedChunk = sanitizedChunkBase && rawChunk.endsWith('\n') && !sanitizedChunkBase.endsWith('\n')
            ? `${sanitizedChunkBase}\n`
            : sanitizedChunkBase;

          if (!suppressStreamingOutput && sanitizedChunk) {
            streamingAccumulator += sanitizedChunk;
          }

          if (providerForRequest === 'codex' && sanitizedChunk) {
            codexStreamBufferRef.current += sanitizedChunk;
            const segments = codexStreamBufferRef.current.split(/\n{2,}/);
            codexStreamBufferRef.current = segments.pop() ?? '';
            const now = new Date();
            const cleanedSegments = segments
              .map(segment => segment.trim())
              .filter(segment => segment && !STATUS_LINE_REGEX.test(segment));

            if (cleanedSegments.length > 0) {
              setCurrentSession(prev => {
                if (!prev) return prev;
                const messages = prev.messages ? [...prev.messages] : [];
                cleanedSegments.forEach(segment => {
                  messages.push({
                    role: 'assistant',
                    content: segment,
                    timestamp: now
                  });
                });
                return {
                  ...prev,
                  messages,
                  lastActivity: now
                };
              });
            } else {
              setCurrentSession(prev => prev
                ? { ...prev, lastActivity: now }
                : prev);
            }

            const displayBufferBase = filterStatusLines(codexStreamBufferRef.current);
            setStreamingOutput(displayBufferBase.replace(/\n{2,}$/g, '\n'));
          } else {
            if (!suppressStreamingOutput && sanitizedChunk) {
              setStreamingOutput(streamingAccumulator);
            }

            if (sanitizedChunk) {
              const cleanedChunk = sanitizedChunk
                .split('\n')
                .filter(line => line && !STATUS_LINE_REGEX.test(line.trim()))
                .join('\n');

              if (!cleanedChunk) {
                setCurrentSession(prev => prev
                  ? { ...prev, lastActivity: new Date() }
                  : prev);
                return;
              }

              setCurrentSession(prev => {
                if (!prev) return prev;
                const now = new Date();
                const messages = prev.messages ? [...prev.messages] : [];
                const lastMessage = messages[messages.length - 1];

                if (!lastMessage || lastMessage.role !== 'assistant') {
                  messages.push({
                    role: 'assistant',
                    content: cleanedChunk,
                    timestamp: now
                  });
                } else {
                  messages[messages.length - 1] = {
                    ...lastMessage,
                    content: `${lastMessage.content || ''}${cleanedChunk}`,
                    timestamp: now
                  };
                }

                return {
                  ...prev,
                  messages,
                  lastActivity: now
                };
              });
            } else {
              setCurrentSession(prev => prev
                ? {
                    ...prev,
                    lastActivity: new Date()
                  }
                : prev);
            }
          }
          return;
        }

        if (event.type === 'tool_start') {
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
          return;
        }

        if (event.type === 'tool_complete') {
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
          return;
        }

        if (event.type === 'complete') {
          streamedSessionId = event.sessionId;
          console.log('✅ [AgentSessionDialog] Session completed', event);
          if (providerForRequest === 'codex') {
            if (codexStreamBufferRef.current.trim()) {
              const finalSegment = filterStatusLines(codexStreamBufferRef.current)
                .split('\n')
                .map(line => line.trim())
                .filter(line => line)
                .join('\n')
                .trim();
              codexStreamBufferRef.current = '';
              if (finalSegment) {
                setCurrentSession(prev => {
                  if (!prev) return prev;
                  const messages = prev.messages ? [...prev.messages] : [];
                  messages.push({
                    role: 'assistant',
                    content: finalSegment,
                    timestamp: new Date()
                  });
                  return {
                    ...prev,
                    messages,
                    lastActivity: new Date()
                  };
                });
              }
            }
            setStreamingOutput('');
          }
          return;
        }

        if (event.type === 'error') {
          const errorMessage = typeof event.error === 'string' ? event.error : 'Unknown error';
          const errorObject = new Error(errorMessage);
          streamError = errorObject;
          if (throwOnError) {
            throw errorObject;
          }
        }
      };

      const electronAPI = typeof window !== 'undefined' ? window.electronAPI : undefined;
      const hasIpcExecuteOneShot = Boolean(electronAPI?.agentSessions?.executeOneShot);

      if (hasIpcExecuteOneShot) {
        const streamId = `agents:execute-one-shot:${crypto.randomUUID()}`;
        setActiveStreamId(streamId);

        const unsubscribe = electronAPI!.agentSessions.onExecuteOneShotStream(
          streamId,
          (payload: any) => {
            try {
              processEvent(payload, { throwOnError: false });
            } catch (eventError) {
              console.warn('⚠️ [AgentSessionDialog] IPC stream event handling error:', eventError);
            }
          }
        );

        streamCleanupRef.current = () => {
          electronAPI!.agentSessions.removeExecuteOneShotListeners(streamId);
          if (typeof unsubscribe === 'function') {
            unsubscribe();
          }
        };

        try {
        await electronAPI!.agentSessions.executeOneShot({
          agentId,
          provider: providerForRequest,
          query: messageContent,
          sessionId: effectiveSessionId,
          streamId,
          model: modelForRequest
        });
        } finally {
          if (streamCleanupRef.current) {
            streamCleanupRef.current();
            streamCleanupRef.current = null;
          }
          setActiveStreamId(null);
        }

        if (streamError) {
          throw streamError;
        }
      } else {
        const controller = new AbortController();
        setAbortController(controller);

        const url = `http://localhost:49117/agents/${agentId}/execute-one-shot`;
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
        body: JSON.stringify({
          provider: providerForRequest,
          query: messageContent,
          sessionId: effectiveSessionId,
          ...(modelForRequest ? { model: modelForRequest } : {})
        }),
          signal: controller.signal
        });

        if (!response.ok || !response.body) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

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
              processEvent(event, { throwOnError: true });
            } catch (parseError) {
              console.warn('⚠️ [AgentSessionDialog] Failed to parse SSE event:', segment, parseError);
            }
          }
        }
      }

      if (cancelRequestedRef.current) {
        console.log('🛑 [AgentSessionDialog] Stream cancelled by user');
        return;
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
          const convoProvider = result.conversation.metadata?.provider;
          if (convoProvider === 'claude' || convoProvider === 'codex') {
            setSelectedProvider(convoProvider);
          }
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
      setActiveStreamId(null);
      setStreamingOutput('');
      setMessage('');
      codexStreamBufferRef.current = '';
      if (streamCleanupRef.current) {
        streamCleanupRef.current();
        streamCleanupRef.current = null;
      }
      cancelRequestedRef.current = false;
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

    const trimmedInitial = (initialMessage || '').trim();
    if (autoLaunch && trimmedInitial && !autoLaunchTriggeredRef.current && !loading) {
      autoLaunchTriggeredRef.current = true;
      setMessage('');
      executeMessage(trimmedInitial);
      onAutoLaunchComplete?.();
    }
  }, [autoLaunch, executeMessage, initialMessage, isOpen, loading, onAutoLaunchComplete]);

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
