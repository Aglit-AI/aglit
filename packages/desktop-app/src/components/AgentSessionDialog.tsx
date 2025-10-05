import analyticsService from '@/analytics';
import { AgentConfig, SessionConversation } from '@aglit-ai/types';
import { Bot, FlaskConical, Play, RefreshCcw, Send, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import api from '../hooks/api';
import { useToast } from '../hooks/useToast';
import { ToolTestModal } from '../pages/tools/ToolTestModal';
import { useAgentStore } from '../stores/agentStore';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { MCPTool } from '../types/toolTypes';
import { ensureAskPrefix } from '../utils/messagePrefix';
import { Dialog } from './Dialog';
import { EnhancementSummaryCard } from './EnhancementSummaryCard';
import { SessionViewerDialog, ThinkingLogEntry } from './SessionViewerDialog';

type Provider = 'claude' | 'codex';

type BuilderType = 'agent' | 'tool';

interface BuilderCatalogEntry<T> {
  id: string;
  name: string;
  signature: string;
  updatedAt?: string | number | null;
  item: T;
}

interface AgentHighlight {
  kind: 'agent';
  changeType: 'created' | 'updated';
  agent: AgentConfig;
  timestamp: number;
}

interface ToolHighlight {
  kind: 'tool';
  changeType: 'created' | 'updated';
  tool: MCPTool & { updatedAt?: string | null; version?: number | null };
  timestamp: number;
}

type BuilderHighlight = AgentHighlight | ToolHighlight;

interface AgentQuickTestModalProps {
  agent: AgentConfig;
  isOpen: boolean;
  provider: Provider;
  onClose: () => void;
}

function BuilderHighlightsPanel({
  highlights,
  isLoading,
  onTestTool,
  onTestAgent,
}: {
  highlights: BuilderHighlight[];
  isLoading: boolean;
  onTestTool: (tool: MCPTool) => void;
  onTestAgent: (agent: AgentConfig) => void;
}) {
  const showEmptyState = highlights.length === 0 && !isLoading;
  return (
    <div className="flex h-full flex-col rounded-2xl border border-blue-500/20 bg-gradient-to-br from-slate-900/80 via-slate-950/80 to-slate-900/60 p-5 shadow-[0_0_45px_rgba(59,130,246,0.18)]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-blue-200/80">
            <Sparkles className="h-4 w-4 animate-pulse" />
            Live Test Bench
          </div>
          <p className="mt-1 text-xs text-blue-200/60">
            Recently created or updated items appear here for instant smoke testing.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isLoading ? (
            <RefreshCcw className="h-4 w-4 animate-spin text-blue-200/70" />
          ) : null}
          <div className="rounded-full border border-blue-400/20 bg-slate-900/80 px-2.5 py-1 text-xs text-blue-200/70">
            {highlights.length}
          </div>
        </div>
      </div>

      <div className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1">
        {isLoading && highlights.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 rounded-xl border border-blue-400/10 bg-slate-900/40 py-10 text-blue-200/60">
            <RefreshCcw className="h-6 w-6 animate-spin" />
            <span className="text-sm font-medium">Syncing catalog…</span>
          </div>
        ) : showEmptyState ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 rounded-xl border border-blue-400/10 bg-slate-900/40 py-10 text-blue-200/60">
            <FlaskConical className="h-6 w-6" />
            <p className="text-sm text-center leading-relaxed">
              No new items yet. Start building and the builder will drop fresh tools and agents here to try.
            </p>
          </div>
        ) : (
          highlights.map(item => (
            <div
              key={`${item.kind}-${item.kind === 'tool' ? item.tool.id : item.agent.id}-${item.timestamp}`}
              className="group rounded-xl border border-blue-400/20 bg-slate-900/50 p-4 transition-all duration-300 hover:-translate-y-0.5 hover:border-blue-300/40 hover:bg-slate-900/70"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-blue-300/80">
                    {item.changeType === 'created' ? 'New' : 'Updated'} {item.kind === 'tool' ? 'Tool' : 'Agent'}
                  </p>
                  <h4 className="mt-1 text-lg font-semibold text-blue-50">
                    {item.kind === 'tool' ? item.tool.displayName || item.tool.name : item.agent.name}
                  </h4>
                  <p className="mt-1 text-sm text-blue-200/70 line-clamp-3">
                    {item.kind === 'tool'
                      ? item.tool.description || 'Output-focused helper ready for action.'
                      : item.agent.shortDescription || item.agent.description || 'Agent available for a quick dry run.'}
                  </p>
                </div>
                <div className="rounded-full border border-blue-400/20 bg-slate-900/80 px-3 py-1 text-xs font-semibold text-blue-200/70">
                  {item.changeType === 'created' ? 'Fresh' : 'Revamped'}
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                {item.kind === 'tool' ? (
                  <button
                    type="button"
                    onClick={() => onTestTool(item.tool)}
                    className="inline-flex items-center gap-2 rounded-lg border border-transparent bg-gradient-to-r from-cyan-500/80 via-sky-500/80 to-blue-500/80 px-4 py-2 text-sm font-semibold text-white shadow-[0_0_25px_rgba(59,130,246,0.25)] transition-all duration-200 hover:shadow-[0_0_35px_rgba(59,130,246,0.45)] focus:outline-none focus:ring-2 focus:ring-blue-400/40"
                  >
                    <Play className="h-4 w-4" />
                    Test Tool
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onTestAgent(item.agent)}
                    className="inline-flex items-center gap-2 rounded-lg border border-transparent bg-gradient-to-r from-emerald-500/80 via-teal-500/80 to-blue-500/70 px-4 py-2 text-sm font-semibold text-white shadow-[0_0_25px_rgba(16,185,129,0.25)] transition-all duration-200 hover:shadow-[0_0_35px_rgba(16,185,129,0.45)] focus:outline-none focus:ring-2 focus:ring-emerald-400/40"
                  >
                    <Bot className="h-4 w-4" />
                    Quick Chat
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function AgentQuickTestModal({ agent, isOpen, provider, onClose }: AgentQuickTestModalProps) {
  const [message, setMessage] = useState('');
  const [output, setOutput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeStreamId, setActiveStreamId] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setMessage('');
      setOutput('');
      setError(null);
      if (activeStreamId && window.electronAPI?.agentSessions) {
        window.electronAPI.agentSessions.removeExecuteOneShotListeners(activeStreamId);
        setActiveStreamId(null);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    }
  }, [isOpen, activeStreamId]);

  const handleCancel = useCallback(() => {
    try {
      if (activeStreamId && window.electronAPI?.agentSessions) {
        window.electronAPI.agentSessions.cancelExecuteOneShot(activeStreamId);
        window.electronAPI.agentSessions.removeExecuteOneShotListeners(activeStreamId);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    } catch (cancelError) {
      console.warn('⚠️ [AgentQuickTestModal] Cancel request failed:', cancelError);
    } finally {
      abortControllerRef.current = null;
      setActiveStreamId(null);
      setLoading(false);
    }
  }, [activeStreamId]);

  const executeTest = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed) {
      return;
    }

    setLoading(true);
    setOutput('');
    setError(null);

    const processEvent = (event: any) => {
      if (!event || typeof event !== 'object') {
        return;
      }

      if (event.type === 'output' || event.type === 'error_output') {
        const chunk = typeof event.data === 'string'
          ? event.data.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
          : '';
        if (!chunk) {
          return;
        }
        setOutput(prev => (prev ? `${prev}${chunk}` : chunk));
      } else if (event.type === 'error') {
        const errMessage = typeof event.error === 'string' && event.error
          ? event.error
          : 'Agent reported an error while running the test.';
        throw new Error(errMessage);
      }
    };

    const cleanup = () => {
      if (activeStreamId && window.electronAPI?.agentSessions) {
        window.electronAPI.agentSessions.removeExecuteOneShotListeners(activeStreamId);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current = null;
      }
      setActiveStreamId(null);
    };

    try {
      const electronAPI = typeof window !== 'undefined' ? window.electronAPI : undefined;
      const hasIpc = Boolean(electronAPI?.agentSessions?.executeOneShot);

      if (hasIpc) {
        const streamId = `agents:quick-test:${crypto.randomUUID()}`;
        setActiveStreamId(streamId);

        const unsubscribe = electronAPI!.agentSessions.onExecuteOneShotStream(streamId, payload => {
          try {
            processEvent(payload);
          } catch (eventError) {
            console.error('❌ [AgentQuickTestModal] Stream event error:', eventError);
            setError(eventError instanceof Error ? eventError.message : 'Unknown stream error');
          }
        });

        try {
          await electronAPI!.agentSessions.executeOneShot({
            agentId: agent.id,
            provider,
            query: trimmed,
            streamId,
          });
        } finally {
          electronAPI!.agentSessions.removeExecuteOneShotListeners(streamId);
          if (typeof unsubscribe === 'function') {
            unsubscribe();
          }
          setActiveStreamId(null);
        }
      } else {
        const controller = new AbortController();
        abortControllerRef.current = controller;
        const response = await fetch(`http://localhost:49117/agents/${agent.id}/execute-one-shot`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ provider, query: trimmed }),
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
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
            if (!payload) continue;

            try {
              const event = JSON.parse(payload);
              processEvent(event);
            } catch (parseError) {
              console.warn('⚠️ [AgentQuickTestModal] Failed to parse SSE event:', segment, parseError);
            }
          }
        }
      }
    } catch (err: unknown) {
      console.error('❌ [AgentQuickTestModal] Test execution failed:', err);
      const errMessage = err instanceof Error ? err.message : 'Unexpected error during agent test.';
      setError(errMessage);
    } finally {
      cleanup();
      setLoading(false);
    }
  }, [agent.id, message, provider, activeStreamId]);

  const handleClose = useCallback(() => {
    if (loading) {
      handleCancel();
    }
    onClose();
  }, [handleCancel, loading, onClose]);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      title={`Quick Test: ${agent.name}`}
      maxWidth="2xl"
      showCloseButton={!loading}
    >
      <div className="space-y-4">
        <p className="text-sm text-blue-200/70">
          Send a quick prompt to validate the agent before leaving the builder. Streaming output appears below.
        </p>

        <textarea
          value={message}
          onChange={event => setMessage(event.target.value)}
          placeholder={`Example: Give me a 2-sentence summary using ${agent.name}.`}
          className="w-full rounded-lg border border-blue-400/20 bg-slate-900/60 px-4 py-3 text-blue-100 placeholder-blue-200/30 focus:border-blue-400/60 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
          rows={3}
          disabled={loading}
        />

        <div className="min-h-[160px] rounded-lg border border-blue-400/20 bg-slate-950/70 p-4">
          {output ? (
            <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap text-sm text-blue-100">
              {output}
            </pre>
          ) : (
            <p className="text-sm text-blue-200/50">
              Output will appear here once the agent starts responding.
            </p>
          )}
        </div>

        {error ? (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3 border-t border-blue-400/20 pt-4">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg px-5 py-2 text-sm font-medium text-blue-200/80 transition-colors duration-200 hover:bg-slate-800/60"
            disabled={loading}
          >
            Close
          </button>
          <div className="flex items-center gap-3">
            {loading && (
              <button
                type="button"
                onClick={handleCancel}
                className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm font-semibold text-red-200 transition-colors duration-200 hover:bg-red-500/20"
              >
                Stop
              </button>
            )}
            <button
              type="button"
              onClick={executeTest}
              disabled={loading || !message.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-emerald-500/80 via-teal-500/80 to-sky-500/80 px-5 py-2 text-sm font-semibold text-white shadow-[0_0_30px_rgba(16,185,129,0.35)] transition-all duration-200 hover:shadow-[0_0_40px_rgba(16,185,129,0.55)] disabled:opacity-50"
            >
              {loading ? (
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              Run Test
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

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
  const [delegateSessionState, setDelegateSessionState] = useState<
    | {
        status: 'running' | 'completed';
        targetAgentName: string;
        targetAgentId?: string;
        delegatedChatId?: string;
        startedAt: Date;
      }
    | null
  >(null);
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
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const agentName = agent?.name || agentId;

  const builderType = useMemo<BuilderType | null>(() => {
    if (!agentId) return null;
    if (agentId === 'agent-builder') return 'agent';
    if (agentId === 'tool-builder') return 'tool';
    return null;
  }, [agentId]);

  const builderCatalogRef = useRef<Map<string, BuilderCatalogEntry<any>>>(new Map());
  const builderHistoryRef = useRef<Map<string, string>>(new Map());
  const builderInitializedRef = useRef(false);
  const [builderHighlights, setBuilderHighlights] = useState<BuilderHighlight[]>([]);
  const [builderSyncing, setBuilderSyncing] = useState(false);
  const [toolTestCandidate, setToolTestCandidate] = useState<(MCPTool & { updatedAt?: string | null; version?: number | null }) | null>(null);
  const [agentTestCandidate, setAgentTestCandidate] = useState<AgentConfig | null>(null);
  const [showToolTestModal, setShowToolTestModal] = useState(false);
  const [showAgentTestModal, setShowAgentTestModal] = useState(false);

  const safeStringify = useCallback((value: unknown): string => {
    try {
      return JSON.stringify(value);
    } catch (error) {
      console.warn('⚠️ [AgentSessionDialog] Failed to stringify value for builder comparison:', error);
      return `${Date.now()}:${Math.random()}`;
    }
  }, []);

  const normalizeTool = useCallback(
    (raw: any): (MCPTool & { updatedAt?: string | null; version?: number | null; metadata?: any; testCases?: any }) | null => {
      if (!raw) {
        return null;
      }
      const id = raw.id || raw.name;
      if (!id) {
        return null;
      }

      const normalized: MCPTool & { updatedAt?: string | null; version?: number | null; metadata?: any; testCases?: any } = {
        id,
        name: raw.name || id,
        description: raw.description || '',
        providerId: raw.providerId,
        category: raw.category,
        categories: raw.categories,
        tags: raw.tags,
        requiredScopes: raw.requiredScopes,
        inputSchema: raw.inputSchema,
        outputSchema: raw.outputSchema,
      };

      if (raw.metadata) {
        normalized.metadata = raw.metadata;
      }
      if (raw.testCases) {
        normalized.testCases = raw.testCases;
      }
      if (raw.updatedAt) {
        normalized.updatedAt = raw.updatedAt;
      }
      if (raw.version !== undefined) {
        normalized.version = raw.version;
      }

      return normalized;
    },
    []
  );

  const fetchBuilderEntries = useCallback(async (): Promise<BuilderCatalogEntry<any>[]> => {
    if (!builderType) {
      return [];
    }

    if (builderType === 'agent') {
      const response = await api.call<{ agents?: AgentConfig[] }>({
        method: 'GET',
        path: '/agents'
      });
      const agentsList = response.agents || [];
      return agentsList
        .filter(agentItem => Boolean(agentItem?.id))
        .map(agentItem => ({
          id: agentItem.id,
          name: agentItem.name || agentItem.id,
          signature: safeStringify(agentItem),
          updatedAt: (agentItem as any).updatedAt ?? (agentItem as any).version ?? null,
          item: agentItem
        } satisfies BuilderCatalogEntry<AgentConfig>));
    }

    const response = await api.call<{ tools?: any[]; availableTools?: any[] }>({
      method: 'GET',
      path: '/user/tools'
    });

    const rawTools = response.tools || response.availableTools || [];
    const entries: BuilderCatalogEntry<MCPTool & { updatedAt?: string | null; version?: number | null }>[] = [];
    for (const rawTool of rawTools) {
      const normalized = normalizeTool(rawTool);
      if (!normalized) {
        continue;
      }
      entries.push({
        id: normalized.id,
        name: normalized.name || normalized.id,
        signature: safeStringify(normalized),
        updatedAt: normalized.updatedAt ?? normalized.version ?? null,
        item: normalized
      });
    }
    return entries;
  }, [builderType, normalizeTool, safeStringify]);

  const captureBuilderHighlights = useCallback((entries: BuilderCatalogEntry<any>[]) => {
    if (!builderType) {
      return;
    }

    if (!builderInitializedRef.current) {
      builderCatalogRef.current = new Map(entries.map(entry => [entry.id, entry]));
      builderHistoryRef.current = new Map(entries.map(entry => [`${builderType}:${entry.id}`, entry.signature]));
      builderInitializedRef.current = true;
      return;
    }

    const previous = builderCatalogRef.current;
    const nextMap = new Map<string, BuilderCatalogEntry<any>>();
    const updates: BuilderHighlight[] = [];
    const now = Date.now();

    for (const entry of entries) {
      nextMap.set(entry.id, entry);
      const prevEntry = previous.get(entry.id);
      let changeType: 'created' | 'updated' | null = null;

      if (!prevEntry) {
        changeType = 'created';
      } else if (prevEntry.signature !== entry.signature) {
        changeType = 'updated';
      }

      if (changeType) {
        const historyKey = `${builderType}:${entry.id}`;
        const lastSignature = builderHistoryRef.current.get(historyKey);
        if (lastSignature === entry.signature) {
          continue;
        }

        builderHistoryRef.current.set(historyKey, entry.signature);

        if (builderType === 'tool') {
          updates.push({
            kind: 'tool',
            changeType,
            tool: entry.item as MCPTool,
            timestamp: now + updates.length,
          });
        } else {
          updates.push({
            kind: 'agent',
            changeType,
            agent: entry.item as AgentConfig,
            timestamp: now + updates.length,
          });
        }
      }
    }

    builderCatalogRef.current = nextMap;

    if (updates.length === 0) {
      return;
    }

    setBuilderHighlights(prev => {
      const combined = [...updates, ...prev];
      const seen = new Set<string>();
      const deduped: BuilderHighlight[] = [];

      for (const highlight of combined) {
        const key = highlight.kind === 'tool'
          ? `tool:${highlight.tool.id}:${(highlight.tool as any).updatedAt ?? highlight.timestamp}`
          : `agent:${highlight.agent.id}:${(highlight.agent as any).updatedAt ?? highlight.timestamp}`;

        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        deduped.push(highlight);
        if (deduped.length >= 6) {
          break;
        }
      }

      return deduped;
    });

    const toolUpdates = updates.filter((update): update is ToolHighlight => update.kind === 'tool');
    const agentUpdates = updates.filter((update): update is AgentHighlight => update.kind === 'agent');

    if (typeof window !== 'undefined') {
      if (toolUpdates.length > 0) {
        window.dispatchEvent(new CustomEvent('builder:tools-updated', {
          detail: {
            tools: toolUpdates.map(update => update.tool),
          }
        }));
      }
      if (agentUpdates.length > 0) {
        window.dispatchEvent(new CustomEvent('builder:agents-updated', {
          detail: {
            agents: agentUpdates.map(update => update.agent),
          }
        }));
      }
    }

    if (agentUpdates.length > 0) {
      Promise.resolve(useAgentStore.getState().refreshAgents?.()).catch(error => {
        console.warn('⚠️ [AgentSessionDialog] Failed to refresh agent store after builder update:', error);
      });
    }
  }, [builderType]);

  const refreshBuilderCatalog = useCallback(
    async (silent = false) => {
      if (!builderType) {
        return;
      }

      if (!silent) {
        setBuilderSyncing(true);
      }

      try {
        const entries = await fetchBuilderEntries();
        captureBuilderHighlights(entries);
      } catch (error) {
        console.error('❌ [AgentSessionDialog] Failed to refresh builder catalog:', error);
      } finally {
        if (!silent) {
          setBuilderSyncing(false);
        }
      }
    },
    [builderType, captureBuilderHighlights, fetchBuilderEntries]
  );

  const handleExecuteToolFromModal = useCallback(
    async (
      tool: MCPTool,
      parameters: Record<string, any>,
      browserProfileId?: string,
      terminalProfileId?: string,
      sessionId?: string
    ) => {
      try {
        const body: any = {
          params: {
            name: tool.id,
            arguments: parameters,
          },
        };

        if (sessionId && sessionId.trim()) {
          const trimmedSession = sessionId.trim();
          body._meta = { ...(body._meta || {}), sessionId: trimmedSession };
          body.params.context = { ...(body.params.context || {}), sessionId: trimmedSession };

          if ((tool?.inputSchema as any)?.properties?.sessionId) {
            body.params.arguments = { ...body.params.arguments, sessionId: trimmedSession };
          }

          if ((tool?.inputSchema as any)?.properties?.context?.properties?.sessionId) {
            body.params.arguments = {
              ...body.params.arguments,
              context: {
                ...(body.params.arguments.context || {}),
                sessionId: trimmedSession,
              }
            };
          }
        }

        if (browserProfileId || terminalProfileId) {
          body.profiles = {};
          if (browserProfileId) body.profiles.browser = browserProfileId;
          if (terminalProfileId) body.profiles.terminal = terminalProfileId;
        }

        return await api.call({
          method: 'POST',
          path: '/agents/root-agent/tools/execute',
          body,
        });
      } catch (error) {
        console.error('❌ [AgentSessionDialog] Tool execution failed:', error);
        throw error;
      }
    },
    []
  );

  const handleOpenToolTest = useCallback((tool: MCPTool) => {
    setToolTestCandidate(tool);
    setShowToolTestModal(true);
  }, []);

  const handleOpenAgentTest = useCallback((agentConfig: AgentConfig) => {
    setAgentTestCandidate(agentConfig);
    setShowAgentTestModal(true);
  }, []);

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

      // If this session is still actively streaming, restore the streaming UI state
      // Note: activeSessions is NOT in dependency array to avoid re-running this effect
      // when unrelated sessions change state
      const isSessionActive = Boolean(activeSessions[initialSession.id]);
      if (isSessionActive) {
        console.log('📋 [AgentSessionDialog] Reopened active session:', initialSession.id);
        // Set loading state to show stop button and streaming indicators
        setLoading(true);
        // The streaming output should be restored from sessionStorage automatically
      } else {
        // Session is complete, ensure loading is false
        setLoading(false);
      }
    }
  }, [
    agentId,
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
    setDelegateSessionState(null);
    setAbortController(null);
    setLoading(false);
    if (activeStreamStorageKeyRef.current) {
      sessionStorage.removeItem(activeStreamStorageKeyRef.current);
      activeStreamStorageKeyRef.current = null;
    }
    // Don't mark session as complete when just closing the dialog
    // The session should remain active in the store until the stream actually completes
    // This ensures the "Responding" indicator stays visible in the recent panel
    // markSessionComplete is called when the stream finishes in executeMessage
    activeStreamingSessionIdRef.current = null;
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
    setDelegateSessionState(null);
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
      setDelegateSessionState(null);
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

      markSessionActive(effectiveSessionId, {
        agentId,
        agentName,
        title: baseSession.title,
        provider: providerForRequest,
        lastActivity: Date.now()
      });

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

          if (event.data?.toolName === 'delegate' || event.data?.toolName === 'delegate_task') {
            const targetAgentName =
              event.data?.arguments?.targetAgentName ||
              event.data?.arguments?.targetAgentId ||
              'Delegated Agent';
            const targetAgentId = event.data?.arguments?.targetAgentId;
            setDelegateSessionState({
              status: 'running',
              targetAgentName,
              targetAgentId,
              delegatedChatId: undefined,
              startedAt: new Date(),
            });
            setStreamingOutput(targetAgentName);
            setThinkingLog(prev => [
              {
                id: `delegate-start-${Date.now()}`,
                text: `Delegating to ${targetAgentName}…`,
                timestamp: new Date(),
                kind: 'status',
              },
              ...prev,
            ]);
          }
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
                duration: undefined,
                metadata: event.data.metadata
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

          if (event.data?.toolName === 'delegate' || event.data?.toolName === 'delegate_task') {
            const delegatedChatId =
              event.data?.result?.data?.delegatedChatId ||
              event.data?.result?.delegatedChatId ||
              event.data?.fullToolData?.response?.data?.delegatedChatId;

            setDelegateSessionState(prev =>
              prev
                ? {
                    ...prev,
                    status: 'completed',
                    delegatedChatId: delegatedChatId || prev.delegatedChatId,
                  }
                : prev
            );

            setThinkingLog(prev => [
              {
                id: `delegate-complete-${Date.now()}`,
                text: 'Delegated agent finished. Resuming original agent…',
                timestamp: new Date(),
                kind: 'status',
              },
              ...prev,
            ]);

            setStreamingOutput('');
          }
          setCurrentSession(prev => {
            if (!prev) return prev;
            const toolExecutions = prev.toolExecutions ? [...prev.toolExecutions] : [];
            const index = toolExecutions.findIndex(tool => tool.id === event.data.id);

            if (index !== -1) {
              toolExecutions[index] = {
                ...toolExecutions[index],
                result: event.data.result,
                isError: event.data.isError,
                fullToolData: event.data.fullToolData,
                metadata: event.data.metadata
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
                fullToolData: event.data.fullToolData,
                metadata: event.data.metadata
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
          setDelegateSessionState(null);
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
      setDelegateSessionState(null);
      if (enhancementTarget) {
        scheduleTargetRefresh(300);
      }
      if (builderType) {
        void refreshBuilderCatalog(true);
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
    refreshBuilderCatalog,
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
    if (!builderType) {
      if (!isOpen) {
        builderCatalogRef.current.clear();
        builderHistoryRef.current.clear();
        builderInitializedRef.current = false;
        if (builderHighlights.length > 0) {
          setBuilderHighlights([]);
        }
        setBuilderSyncing(false);
      }
      return;
    }

    if (!isOpen) {
      builderCatalogRef.current.clear();
      builderHistoryRef.current.clear();
      builderInitializedRef.current = false;
      if (builderHighlights.length > 0) {
        setBuilderHighlights([]);
      }
      setBuilderSyncing(false);
      return;
    }

    builderCatalogRef.current.clear();
    builderHistoryRef.current.clear();
    builderInitializedRef.current = false;
    setBuilderHighlights([]);
    setBuilderSyncing(true);

    let cancelled = false;

    (async () => {
      try {
        const entries = await fetchBuilderEntries();
        if (!cancelled) {
          captureBuilderHighlights(entries);
        }
      } catch (error) {
        console.error('❌ [AgentSessionDialog] Failed to initialize builder catalog:', error);
      } finally {
        if (!cancelled) {
          setBuilderSyncing(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [builderType, isOpen, fetchBuilderEntries, captureBuilderHighlights, builderHighlights.length]);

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
        thinkingLog={thinkingLog}
        onAbort={loading ? handleCancel : undefined}
        followUpMessage={message}
        onFollowUpMessageChange={setMessage}
        onSendFollowUp={executeMessage}
        isSendingFollowUp={loading}
        followUpProvider={selectedProvider}
        examplePhrases={agent?.examplePhrases?.map(p => p.phrase) || []}
        enhancementSummary={enhancementSummaryData}
        delegationState={delegateSessionState}
      />
    );
  }

  const userMessageHasContent = Boolean(message.trim());
  const initialPromptAvailable = Boolean(initialMessageRef.current.trim());
  const allowInitialOnlySend = Boolean(!sessionId && initialPromptAvailable && !shouldPrefillInitialMessage);
  const launchDisabled = loading || (!userMessageHasContent && !allowInitialOnlySend);
  const computedPlaceholder = messagePlaceholder
    ?? (builderType === 'tool'
      ? 'Example: Build a tool that audits weekly spend from our finance database and posts a Slack summary.'
      : builderType === 'agent'
        ? 'Example: Craft an agent that triages customer feedback and files crisp bug reports.'
        : 'Example: Create a summary of the latest commits and propose follow-up tasks.');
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

  const dialogTitle = builderType === 'tool'
    ? 'Tool Builder Studio'
    : builderType === 'agent'
      ? 'Agent Builder Studio'
      : enhancementTarget
        ? 'Launch Enhanced Agent'
        : `Launch Session: ${agentName}`;

  const containerLayoutClass = builderType
    ? 'flex flex-col gap-6 lg:flex-row'
    : 'space-y-6';

  const primaryColumnClass = builderType
    ? 'flex-1 space-y-6'
    : 'space-y-6';

  const instructionHeading = builderType === 'tool'
    ? 'Describe the tool you want to craft'
    : builderType === 'agent'
      ? 'Describe the agent you want to iterate on'
      : enhancementTarget
        ? 'Tell the builder what to enhance'
        : `What should ${agentName} work on?`;

  const instructionBody = builderType === 'tool'
    ? 'Explain the workflow, data taps, and desired output so the Tool Builder can scaffold the right implementation.'
    : builderType === 'agent'
      ? 'Share the responsibilities, guardrails, and tools this agent needs so the Agent Builder can wire everything together.'
      : enhancementTarget
        ? 'Provide context and desired improvements. The builder will review the current configuration, adjust tooling, and suggest updates.'
        : 'Describe the task to start a new session. You can send follow-ups later without leaving this dialog, and reuse the same session ID across Codex and Claude.';

  const builderPanelWidthClass = builderType ? 'w-full lg:w-[320px] xl:w-[360px]' : '';

  return (
    <>
      <Dialog
        isOpen
        onClose={handleClose}
        title={dialogTitle}
        maxWidth={builderType ? '5xl' : '3xl'}
        showCloseButton={!loading}
      >
        <div className={containerLayoutClass}>
          <div className={primaryColumnClass}>
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div className="max-w-xl space-y-2">
                <h3 className="text-lg font-semibold text-blue-100">
                  {instructionHeading}
                </h3>
                <p className="text-sm leading-relaxed text-blue-200/70">
                  {instructionBody}
                </p>
              </div>
              {enhancementSummaryCard ? (
                <div className="w-full lg:max-w-xs">
                  {enhancementSummaryCard}
                </div>
              ) : null}
            </div>

            <div className="rounded-2xl bg-slate-900/60 p-4 shadow-inner shadow-blue-500/10">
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
                className="h-40 w-full resize-none overflow-y-auto rounded-xl border border-blue-400/30 bg-slate-950/70 px-4 py-3 text-blue-100 placeholder-blue-300/40 focus:border-blue-300/60 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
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
                className="rounded-lg px-6 py-3 text-slate-300 transition-colors duration-300 hover:bg-slate-800/50 disabled:opacity-50"
                disabled={loading}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => executeMessage()}
                disabled={launchDisabled}
                className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] transition-all duration-300 hover:scale-105 hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {loading ? (
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                <span>{loading ? `${agentName} is thinking...` : 'Launch'}</span>
              </button>
            </div>
          </div>

          {builderType ? (
            <div className={`${builderPanelWidthClass} rounded-2xl border border-blue-400/10 bg-slate-900/40 p-1`}>
              <BuilderHighlightsPanel
                highlights={builderHighlights}
                isLoading={builderSyncing}
                onTestTool={handleOpenToolTest}
                onTestAgent={handleOpenAgentTest}
              />
            </div>
          ) : null}
        </div>
      </Dialog>

      {builderType === 'tool' ? (
        <ToolTestModal
          tool={showToolTestModal && toolTestCandidate ? toolTestCandidate : null}
          isOpen={showToolTestModal}
          onClose={() => {
            setShowToolTestModal(false);
            setToolTestCandidate(null);
          }}
          onExecuteTool={handleExecuteToolFromModal}
        />
      ) : null}

      {builderType === 'agent' && agentTestCandidate ? (
        <AgentQuickTestModal
          agent={agentTestCandidate}
          isOpen={showAgentTestModal}
          provider={selectedProvider}
          onClose={() => {
            setShowAgentTestModal(false);
            setAgentTestCandidate(null);
          }}
        />
      ) : null}
    </>
  );
}
