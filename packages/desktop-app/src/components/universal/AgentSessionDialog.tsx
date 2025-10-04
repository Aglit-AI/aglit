import analyticsService from '@/analytics';
import { AgentConfig, SessionConversation } from '@aglit-ai/types';
import { Send } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';
import { useAgentStore } from '../../stores/agentStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';
import { ensureAskPrefix } from '../../utils/messagePrefix';
import { Dialog } from './Dialog';
import { SessionViewerDialog, ThinkingLogEntry } from './SessionViewerDialog';
import { EnhancementSummaryCard } from './EnhancementSummaryCard';

type Provider = 'claude' | 'codex';

interface AgentSessionDialogProps {
  isOpen: boolean;
  onClose: () => void;
  agentId: string;
  provider: Provider;
  initialMessage?: string;
  autoLaunch?: boolean;
  onAutoLaunchComplete?: () => void;
  initialSession?: SessionConversation | null;
  shouldPrefillInitialMessage?: boolean;
  messagePlaceholder?: string;
  maxMessageLines?: number;
  enhancementTarget?: {
    id: string;
    name: string;
    description?: string | null;
    version?: number | null;
    updatedAt?: string | null;
    summaryTitle?: string;
  } | null;
}

export function AgentSessionDialog({
  isOpen,
  onClose,
  agentId,
  provider,
  initialMessage,
  autoLaunch = false,
  onAutoLaunchComplete,
  initialSession = null,
  shouldPrefillInitialMessage = true,
  messagePlaceholder,
  maxMessageLines = 10,
  enhancementTarget = null
}: AgentSessionDialogProps) {
  const [message, setMessage] = useState(() => (shouldPrefillInitialMessage ? initialMessage || '' : ''));
  const [selectedProvider, setSelectedProvider] = useState<Provider>(provider);
  const [loading, setLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [showSessionViewer, setShowSessionViewer] = useState(false);
  const [currentSession, setCurrentSession] = useState<SessionConversation | null>(null);
  const [streamingOutput, setStreamingOutput] = useState('');
  const [thinkingLog, setThinkingLog] = useState<ThinkingLogEntry[]>([]);
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  const [activeStreamId, setActiveStreamId] = useState<string | null>(null);
  const streamCleanupRef = useRef<(() => void) | null>(null);
  const cancelRequestedRef = useRef(false);
  const codexStreamBufferRef = useRef('');
  const autoLaunchTriggeredRef = useRef(false);
  const activeStreamStorageKeyRef = useRef<string | null>(null);
  const activeStreamingSessionIdRef = useRef<string | null>(null);
  const initialMessageRef = useRef(initialMessage || '');
  const targetRefreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [targetInfo, setTargetInfo] = useState<{
    id: string;
    name: string;
    description?: string | null;
    version?: number | null;
    updatedAt?: string | null;
  } | null>(null);
  const [recentTargetUpdate, setRecentTargetUpdate] = useState<{ version: number; timestamp: number } | null>(null);

  const { info } = useToast();
  const agents = useAgentStore(state => state.agents);
  const agent = agents.find(a => a.id === agentId);
  const markSessionActive = useSessionStreamingStore(state => state.markActive);
  const markSessionComplete = useSessionStreamingStore(state => state.markComplete);
  const replaceActiveSessionId = useSessionStreamingStore(state => state.replaceSessionId);
  const agentName = agent?.name || agentId;

  // No longer needed - JSON mode provides clean text output

  const normalizeProvider = useCallback((value: string | undefined): Provider => {
    if (value && value.toLowerCase() === 'codex') {
      return 'codex';
    }
    return 'claude';
  }, []);

  const enhancementSummaryTitle = useMemo(() => {
    if (enhancementTarget?.summaryTitle) {
      return enhancementTarget.summaryTitle;
    }
    return enhancementTarget ? 'Launch Enhanced Agent' : 'Launch Session';
  }, [enhancementTarget]);

  const refreshTargetInfo = useCallback(async () => {
    if (!isOpen || !enhancementTarget) {
      return;
    }

    try {
      const agent = await api.call<AgentConfig | undefined>({
        method: 'GET',
        path: `/agents/${enhancementTarget.id}`
      });

      if (!agent) {
        return;
      }

      setTargetInfo(prev => {
        const previousVersion = prev?.version ?? enhancementTarget.version ?? null;
        const nextVersion = typeof agent.version === 'number' ? agent.version : null;

        if (nextVersion !== null) {
          if (previousVersion === null || nextVersion > previousVersion) {
            setRecentTargetUpdate({ version: nextVersion, timestamp: Date.now() });
          }
        }

        return {
          id: enhancementTarget.id,
          name: agent.name || enhancementTarget.name,
          description: agent.shortDescription || agent.description || enhancementTarget.description,
          version: nextVersion,
          updatedAt: agent.updatedAt || enhancementTarget.updatedAt || null
        };
      });
    } catch (error) {
      console.error('❌ [AgentSessionDialog] Failed to refresh enhancement target info:', error);
    }
  }, [enhancementTarget, isOpen]);

  const scheduleTargetRefresh = useCallback((delay = 0) => {
    if (!enhancementTarget || !isOpen) {
      return;
    }

    if (targetRefreshTimeoutRef.current) {
      return;
    }

    targetRefreshTimeoutRef.current = setTimeout(() => {
      targetRefreshTimeoutRef.current = null;
      void refreshTargetInfo();
    }, delay);
  }, [enhancementTarget, isOpen, refreshTargetInfo]);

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

    initialMessageRef.current = normalizedInitial;

    setMessage(shouldPrefillInitialMessage ? normalizedInitial : '');
    setSelectedProvider(provider);
    setSessionId(null);
    setCurrentSession(null);
    setShowSessionViewer(false);
    setStreamingOutput('');
    setThinkingLog([]);
    setAbortController(null);
    setLoading(false);

    if (enhancementTarget) {
      setTargetInfo({
        id: enhancementTarget.id,
        name: enhancementTarget.name,
        description: enhancementTarget.description,
        version: enhancementTarget.version ?? null,
        updatedAt: enhancementTarget.updatedAt ?? null
      });
      setRecentTargetUpdate(null);
      scheduleTargetRefresh();
    } else {
      setTargetInfo(null);
      setRecentTargetUpdate(null);
    }

    if (initialSession) {
      setCurrentSession(initialSession);
      setSessionId(initialSession.id);
      setShowSessionViewer(true);
      setSelectedProvider(normalizeProvider(initialSession.metadata?.provider));
    }
  }, [
    enhancementTarget,
    initialMessage,
    initialSession,
    isOpen,
    normalizeProvider,
    provider,
    scheduleTargetRefresh,
    shouldPrefillInitialMessage
  ]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const currentId = currentSession?.id || sessionId || null;
    if (!currentId) return;

    const key = `agent-session-stream-${currentId}`;
    if (activeStreamStorageKeyRef.current === key) {
      return;
    }

    activeStreamStorageKeyRef.current = key;
    const saved = sessionStorage.getItem(key);
    if (saved) {
      setStreamingOutput(saved);
    } else {
      setStreamingOutput('');
    }
  }, [isOpen, currentSession?.id, sessionId]);

  useEffect(() => {
    const key = activeStreamStorageKeyRef.current;
    if (!key) return;

    if (streamingOutput) {
      sessionStorage.setItem(key, streamingOutput);
    } else {
      sessionStorage.removeItem(key);
    }
  }, [streamingOutput]);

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
    if (activeStreamStorageKeyRef.current) {
      sessionStorage.removeItem(activeStreamStorageKeyRef.current);
      activeStreamStorageKeyRef.current = null;
    }
    if (activeStreamingSessionIdRef.current) {
      markSessionComplete(activeStreamingSessionIdRef.current);
      activeStreamingSessionIdRef.current = null;
    }
    initialMessageRef.current = '';
    setTargetInfo(null);
    setRecentTargetUpdate(null);
    if (targetRefreshTimeoutRef.current) {
      clearTimeout(targetRefreshTimeoutRef.current);
      targetRefreshTimeoutRef.current = null;
    }
    onClose();
  }, [activeStreamId, markSessionComplete, onClose]);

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
    setThinkingLog([]);
    info('Session request cancelled');
    if (activeStreamingSessionIdRef.current) {
      markSessionComplete(activeStreamingSessionIdRef.current);
      activeStreamingSessionIdRef.current = null;
    }
  }, [abortController, activeStreamId, info, markSessionComplete]);

  const executeMessage = useCallback(async (overrideMessage?: string) => {
    const sourceMessage = typeof overrideMessage === 'string' ? overrideMessage : message;
    const trimmedMessage = sourceMessage.trim();
    const trimmedInitialPrompt = initialMessageRef.current.trim();
    const isFollowUp = Boolean(sessionId);

    const shouldIncludeInitialPrompt = Boolean(!isFollowUp && trimmedInitialPrompt && (!shouldPrefillInitialMessage || trimmedInitialPrompt !== trimmedMessage));

    const segments: string[] = [];
    if (shouldIncludeInitialPrompt) {
      segments.push(trimmedInitialPrompt);
    }
    if (trimmedMessage && !(shouldIncludeInitialPrompt && trimmedMessage === trimmedInitialPrompt)) {
      segments.push(trimmedMessage);
    }

    const combinedMessage = segments.length > 0
      ? segments.join('\n\n').trim()
      : (trimmedMessage || trimmedInitialPrompt);

    if (!combinedMessage) return;

    if (!overrideMessage) {
      setMessage('');
    }
    const messageContent = isFollowUp
      ? combinedMessage
      : ensureAskPrefix(agentName, combinedMessage);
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

    if (activeStreamingSessionIdRef.current && activeStreamingSessionIdRef.current !== effectiveSessionId) {
      markSessionComplete(activeStreamingSessionIdRef.current);
    }

    activeStreamingSessionIdRef.current = effectiveSessionId;
    markSessionActive(effectiveSessionId);
    let trackedSessionId = effectiveSessionId;

    try {
      if (streamCleanupRef.current) {
        streamCleanupRef.current();
        streamCleanupRef.current = null;
      }

      cancelRequestedRef.current = false;

      setLoading(true);
      setStreamingOutput('');
      setThinkingLog([]);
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
      if (enhancementTarget) {
        scheduleTargetRefresh();
      }
      initialMessageRef.current = '';
      let streamedSessionId: string | null = null;
      let streamingAccumulator = '';
      let streamError: Error | null = null;

      const processEvent = (event: any, { throwOnError }: { throwOnError: boolean }) => {
        if (!event || typeof event !== 'object') {
          return;
        }

        if (event.type === 'system_message') {
          const normalizedChunk = typeof event.data === 'string'
            ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
            : '';

          if (!normalizedChunk) {
            return;
          }

          setThinkingLog(prev => {
            const entry: ThinkingLogEntry = {
              id: 'system-prompt',
              text: normalizedChunk,
              timestamp: new Date(),
              kind: 'thinking'
            };

            if (prev.length > 0 && prev[0].id === 'system-prompt' && prev[0].text === normalizedChunk) {
              return prev;
            }

            const remaining = prev.filter(existing => existing.id !== 'system-prompt');
            return [entry, ...remaining];
          });

          // Add system message to currentSession.messages so SessionViewerDialog can display it
          setCurrentSession(prev => {
            if (!prev) return prev;

            const messages = prev.messages ? [...prev.messages] : [];

            // Check if system message already exists
            const hasSystemMessage = messages.some(msg => msg.role === 'system');

            if (!hasSystemMessage) {
              // Add system message at the beginning
              messages.unshift({
                role: 'system',
                content: normalizedChunk,
                timestamp: new Date()
              });
            }

            return {
              ...prev,
              messages,
              lastActivity: new Date()
            };
          });

          return;
        }

        if (event.type === 'thinking_full_replace') {
          // No longer used with JSON mode - thinking is not streamed
          return;
        }

        if (event.type === 'thinking') {
          // No longer used with JSON mode - thinking is not streamed
          return;
        }

        if (event.type === 'output' || event.type === 'error_output') {
          const normalizedChunk = typeof event.data === 'string'
            ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
            : '';

          if (!normalizedChunk) {
            setCurrentSession(prev => prev
              ? { ...prev, lastActivity: new Date() }
              : prev);
            return;
          }

          // JSON mode provides clean text - no filtering needed
          streamingAccumulator += normalizedChunk;
          setStreamingOutput(streamingAccumulator);

          // Update messages in real-time during streaming
          setCurrentSession(prev => {
            if (!prev) return prev;
            const messages = prev.messages ? [...prev.messages] : [];

            // Find the last assistant message and update it, or create a new one
            const lastMessageIndex = messages.length - 1;
            const lastMessage = messages[lastMessageIndex];

            if (lastMessage && lastMessage.role === 'assistant') {
              // Update existing streaming message
              messages[lastMessageIndex] = {
                ...lastMessage,
                content: streamingAccumulator,
                timestamp: new Date()
              };
            } else {
              // Create new streaming message
              messages.push({
                role: 'assistant',
                content: streamingAccumulator,
                timestamp: new Date()
              });
            }

            return {
              ...prev,
              messages,
              lastActivity: new Date()
            };
          });

          codexStreamBufferRef.current += normalizedChunk;

          return;
        }

        if (event.type === 'message_added') {
          // Codex sends separate message events for each reasoning step
          console.log('💬 [AgentSessionDialog] New message added:', event.message);
          setCurrentSession(prev => {
            if (!prev) return prev;
            const messages = prev.messages ? [...prev.messages] : [];

            // Add the new message to the list
            messages.push({
              role: event.message.role,
              content: event.message.content,
              timestamp: new Date(event.message.timestamp)
            });

            return {
              ...prev,
              messages,
              lastActivity: new Date()
            };
          });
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
          if (enhancementTarget) {
            scheduleTargetRefresh(400);
          }
          return;
        }

        if (event.type === 'complete') {
          console.log('✅ [AgentSessionDialog] Received complete event', event);
          streamedSessionId = event.sessionId;
          if (event.sessionId && event.sessionId !== trackedSessionId) {
            replaceActiveSessionId(trackedSessionId, event.sessionId);
            trackedSessionId = event.sessionId;
            activeStreamingSessionIdRef.current = event.sessionId;
          }
          console.log('✅ [AgentSessionDialog] Session completed', event);

          // Messages are already added during streaming via 'output' events
          // Just update last activity and clean up streaming state
          setCurrentSession(prev => prev
            ? { ...prev, lastActivity: new Date() }
            : prev);

          codexStreamBufferRef.current = '';
          streamingAccumulator = '';
          setStreamingOutput('');
          if (activeStreamStorageKeyRef.current) {
            sessionStorage.removeItem(activeStreamStorageKeyRef.current);
          }
          if (enhancementTarget) {
            scheduleTargetRefresh(250);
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
            streamId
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

      const finalSessionId = streamedSessionId || trackedSessionId || effectiveSessionId;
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
        if (enhancementTarget) {
          scheduleTargetRefresh(250);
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
      if (activeStreamStorageKeyRef.current) {
        sessionStorage.removeItem(activeStreamStorageKeyRef.current);
        activeStreamStorageKeyRef.current = null;
      }
      if (trackedSessionId) {
        markSessionComplete(trackedSessionId);
      }
      if (activeStreamingSessionIdRef.current && activeStreamingSessionIdRef.current !== trackedSessionId) {
        markSessionComplete(activeStreamingSessionIdRef.current);
      }
      activeStreamingSessionIdRef.current = null;
      if (enhancementTarget) {
        scheduleTargetRefresh(300);
      }
    }
  }, [
    agentId,
    agentName,
    currentSession,
    enhancementTarget,
    message,
    markSessionActive,
    markSessionComplete,
    replaceActiveSessionId,
    scheduleTargetRefresh,
    selectedProvider,
    sessionId,
    shouldPrefillInitialMessage
  ]);

  const handleClose = useCallback(() => {
    if (loading) {
      handleCancel();
    }

    resetAndClose();
  }, [handleCancel, loading, resetAndClose]);

  useEffect(() => {
    if (!isOpen) return;

    const trimmedInitial = (initialMessage || '').trim();
    const providerReady = selectedProvider === provider;
    if (!providerReady) {
      return;
    }

    if (autoLaunch && trimmedInitial && !autoLaunchTriggeredRef.current && !loading) {
      autoLaunchTriggeredRef.current = true;
      setMessage('');
      executeMessage(trimmedInitial);
      onAutoLaunchComplete?.();
    }
  }, [
    autoLaunch,
    executeMessage,
    initialMessage,
    isOpen,
    loading,
    onAutoLaunchComplete,
    provider,
    selectedProvider
  ]);

  useEffect(() => {
    if (!recentTargetUpdate) return;
    const timeout = setTimeout(() => {
      setRecentTargetUpdate(null);
    }, 15000);
    return () => clearTimeout(timeout);
  }, [recentTargetUpdate]);

  useEffect(() => {
    return () => {
      if (targetRefreshTimeoutRef.current) {
        clearTimeout(targetRefreshTimeoutRef.current);
        targetRefreshTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      activeStreamStorageKeyRef.current = null;
    }
  }, [isOpen]);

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

  const enhancementSummaryData = targetInfo
    ? {
        title: enhancementSummaryTitle,
        name: targetInfo.name,
        version: targetInfo.version ?? null,
        description: targetInfo.description ?? null,
        updatedAt: targetInfo.updatedAt ?? null,
        recentVersion: recentTargetUpdate?.version ?? null,
        recentUpdateAt: recentTargetUpdate?.timestamp ?? null
      }
    : null;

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
        enhancementSummary={enhancementSummaryData}
      />
    );
  }

  const userMessageHasContent = Boolean(message.trim());
  const initialPromptAvailable = Boolean(initialMessageRef.current.trim());
  const allowInitialOnlySend = Boolean(!sessionId && initialPromptAvailable && !shouldPrefillInitialMessage);
  const launchDisabled = loading || (!userMessageHasContent && !allowInitialOnlySend);
  const computedPlaceholder = messagePlaceholder
    ?? 'Example: Create a summary of the latest commits and propose follow-up tasks.';
  const textareaStyle = maxMessageLines
    ? { lineHeight: 1.5, maxHeight: `${(maxMessageLines * 1.5).toFixed(1)}rem` }
    : { lineHeight: 1.5 };
  const enhancementSummaryCard = enhancementSummaryData ? (
    <EnhancementSummaryCard
      title={enhancementSummaryData.title}
      name={enhancementSummaryData.name}
      version={enhancementSummaryData.version}
      description={enhancementSummaryData.description}
      updatedAt={enhancementSummaryData.updatedAt}
      recentVersion={enhancementSummaryData.recentVersion}
      recentUpdateAt={enhancementSummaryData.recentUpdateAt}
      className="w-full"
    />
  ) : null;

  return (
    <Dialog
      isOpen
      onClose={handleClose}
      title={enhancementTarget ? 'Launch Enhanced Agent' : `Launch Session: ${agentName}`}
      maxWidth="3xl"
      showCloseButton={!loading}
    >
      <div className="space-y-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-2 max-w-xl">
            <h3 className="text-lg font-semibold text-blue-100">
              {enhancementTarget ? 'Tell the builder what to enhance' : `What should ${agentName} work on?`}
            </h3>
            <p className="text-sm text-blue-200/70 leading-relaxed">
              {enhancementTarget
                ? 'Provide context and desired improvements. The builder will review the current configuration, adjust tooling, and suggest updates.'
                : 'Describe the task to start a new session. You can send follow-ups later without leaving this dialog, and reuse the same session ID across Codex and Claude.'}
            </p>
          </div>
          {enhancementSummaryCard ? (
            <div className="w-full lg:max-w-xs">
              {enhancementSummaryCard}
            </div>
          ) : null}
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
            placeholder={computedPlaceholder}
            className="w-full px-4 py-3 bg-slate-800/60 border border-blue-400/30 rounded-lg text-blue-100 placeholder-blue-300/40 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none overflow-y-auto"
            disabled={loading}
            style={textareaStyle}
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
            onClick={() => executeMessage()}
            disabled={launchDisabled}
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
