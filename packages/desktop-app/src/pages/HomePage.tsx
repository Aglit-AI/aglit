import analyticsService from '@/analytics';
import { ScenarioLaunchButton } from '@/components/ScenarioLaunchButton';
import { ChatDialog } from '@/components/chat/dialog/ChatDialog';
import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import type { ChatUIMode } from '@/components/chat/dialog/types';
import { VoiceBarsIcon } from '@/components/icons/VoiceBarsIcon';
import { executeTool } from '@/hooks/useToolsAPI';
import { useTypedTranslation } from '@/i18n';
import type { Agent } from '@/stores/agentStore';
import { useAgentStore } from '@/stores/agentStore';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { useSessionNavigationStore } from '@/stores/sessionNavigationStore';
import { useSessionStreamingStore } from '@/stores/sessionStreamingStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { fetchProviderSettings } from '@/utils/providerSettings';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '@/utils/rootAgentContext';
import { runAgentScenario } from '@/utils/scenarios';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AgentScenario, normalizeExamplePhrase } from '@aglit-ai/types';
import type {
  AgentExamplePhrase,
  Provider,
  RootAgentContextId,
  SessionConversation,
} from '@aglit-ai/types';
import { BUILDER_SHORTCUT_COPY, HOME_PAGE_COPY } from '@aglit-ai/types';
import {
  Bot,
  CalendarClock,
  ChevronRight,
  Globe,
  MessageSquare,
  Smartphone,
  Sparkles,
  Wrench,
} from 'lucide-react';

import { useToast } from '../hooks/useToast';

const AGLIT_ASSISTANT_ID = ROOT_AGENT_ID;

interface HomePageProps {
  onNavigateToAgents?: () => void;
}

type LaunchOptions = {
  examplePhraseTagFilter?: string | string[] | null;
};

// Memoized agent card to prevent unnecessary re-renders during scroll
// Matches the web/mobile app design: no icon, description, no example phrases
const AgentCard = memo(function AgentCard({
  agent,
  onLaunchAgent,
  onLaunchScenario,
  onNavigateToAgent,
  examplePhraseTagFilter,
  defaultDescription,
}: {
  agent: Agent;
  onLaunchAgent: (
    agentId: string,
    examplePhrase?: AgentExamplePhrase | string,
    options?: LaunchOptions,
    mode?: ChatUIMode
  ) => void;
  onLaunchScenario?: (
    agentId: string,
    scenario: AgentScenario,
    options?: LaunchOptions,
    mode?: ChatUIMode
  ) => void;
  onNavigateToAgent: (agentId: string) => void;
  examplePhraseTagFilter?: string | string[] | null;
  defaultDescription: string;
}) {
  const trimmedDescription = agent.shortDescription?.trim() || agent.description?.trim();
  const displayDescription = trimmedDescription
    ? `${trimmedDescription.slice(0, 160)}${trimmedDescription.length > 160 ? '…' : ''}`
    : defaultDescription;

  const launchOptions = useMemo<LaunchOptions | undefined>(() => {
    if (typeof examplePhraseTagFilter === 'undefined') {
      return undefined;
    }
    return { examplePhraseTagFilter };
  }, [examplePhraseTagFilter]);
  const scenarios = agent.scenarios ?? [];

  return (
    <article
      key={agent.id}
      className="flex h-full flex-col justify-between rounded-2xl border border-sky-400/25 bg-slate-950/70 px-5 py-6 transition hover:border-sky-400/45 hover:bg-slate-950/85"
    >
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => onNavigateToAgent(agent.id)}
          className="text-lg font-semibold text-slate-50 line-clamp-1 text-left hover:text-sky-200 transition-colors cursor-pointer focus:outline-none"
        >
          {agent.name}
        </button>
        <p className="text-sm text-slate-300 line-clamp-3">{displayDescription}</p>
      </div>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <ScenarioLaunchButton
          label="Chat"
          icon={<MessageSquare size={14} />}
          scenarios={[]}
          onLaunchDefault={() => onLaunchAgent(agent.id, undefined, launchOptions, 'text')}
          singleButtonClassName="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-blue-400/40 bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 px-3 py-2 text-xs font-semibold text-white shadow-[0_10px_25px_-12px_rgba(37,99,235,0.7)] transition hover:border-blue-300/60 hover:shadow-[0_14px_28px_-14px_rgba(37,99,235,0.8)]"
          enableDropdown={false}
          containerClassName="w-full"
          buttonClassName="inline-flex w-full items-center justify-center gap-2 rounded-l-xl border border-blue-400/40 bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 px-3 py-2 text-xs font-semibold text-white shadow-[0_10px_25px_-12px_rgba(37,99,235,0.7)] transition hover:border-blue-300/60 hover:shadow-[0_14px_28px_-14px_rgba(37,99,235,0.8)]"
          caretButtonClassName="inline-flex items-center justify-center rounded-r-xl border border-blue-400/40 border-l-0 bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 px-2 text-xs font-semibold text-white shadow-[0_10px_25px_-12px_rgba(37,99,235,0.7)] transition hover:border-blue-300/60 hover:shadow-[0_14px_28px_-14px_rgba(37,99,235,0.8)]"
        />
        <ScenarioLaunchButton
          label="Speak"
          icon={<VoiceBarsIcon className="h-3.5 w-3.5" />}
          scenarios={scenarios}
          onLaunchDefault={() => onLaunchAgent(agent.id, undefined, launchOptions, 'voice')}
          singleButtonClassName="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-600/60 bg-slate-900/80 px-3 py-2 text-xs font-semibold text-slate-100 shadow-[0_8px_18px_-10px_rgba(15,23,42,0.8)] transition hover:border-slate-500/70 hover:bg-slate-900"
          onLaunchScenario={
            onLaunchScenario
              ? scenario => onLaunchScenario(agent.id, scenario, launchOptions, 'voice')
              : undefined
          }
          containerClassName="w-full"
          buttonClassName="inline-flex w-full items-center justify-center gap-2 rounded-l-xl border border-slate-600/60 bg-slate-900/80 px-3 py-2 text-xs font-semibold text-slate-100 shadow-[0_8px_18px_-10px_rgba(15,23,42,0.8)] transition hover:border-slate-500/70 hover:bg-slate-900"
          caretButtonClassName="inline-flex items-center justify-center rounded-r-xl border border-slate-600/60 border-l-0 bg-slate-900/80 px-2 text-xs font-semibold text-slate-100 shadow-[0_8px_18px_-10px_rgba(15,23,42,0.8)] transition hover:border-slate-500/70 hover:bg-slate-900"
        />
      </div>
    </article>
  );
});

export function HomePage({ onNavigateToAgents }: HomePageProps) {
  const { t } = useTypedTranslation();
  usePerformanceMonitor('HomePage');
  useWhyDidYouUpdate('HomePage', { onNavigateToAgents });
  const toast = useToast();

  const agentBuilderDefaultPhrase = useMemo(() => {
    const context = resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.agentBuilder);
    return context.defaultInitialMessage || 'Build an agent for me';
  }, []);
  const taskBuilderDefaultPhrase = useMemo(() => {
    const context = resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.taskBuilder);
    return context.defaultInitialMessage || 'Create an automated task for me';
  }, []);
  const toolBuilderDefaultPhrase = useMemo(() => {
    const context = resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.toolBuilder);
    return context.defaultInitialMessage || 'Help me build a tool';
  }, []);
  const agents = useAgentStore(state => state.agents);
  const setCurrentAgent = useAgentStore(state => state.setCurrentAgent);
  const openSettings = useSettingsStore(state => state.openSettings);
  const [_remoteConfigStatus, setRemoteConfigStatus] = useState<Record<string, boolean>>({});
  const fetchPreferredProvider = useCallback(async (): Promise<{
    provider: Provider;
    model?: string;
  }> => {
    try {
      const { chatProvider: provider, chatModel: model } = await fetchProviderSettings();
      const safeModel = model ?? undefined;

      if (preferredProviderRef.current !== provider) {
        preferredProviderRef.current = provider;
        setSessionProvider(provider);
      }

      if (preferredModelRef.current !== safeModel) {
        preferredModelRef.current = safeModel;
        setSessionModel(safeModel);
      }

      return { provider, model: safeModel };
    } catch (error) {
      console.error('❌ [HomePage] Failed to resolve preferred provider:', error);
      return {
        provider: preferredProviderRef.current,
        model: preferredModelRef.current,
      };
    }
  }, []);
  const [showChatDialog, setShowChatDialog] = useState(false);
  const [sessionAgentId, setSessionAgentId] = useState('');
  const [_sessionProvider, setSessionProvider] = useState<Provider>('codex');
  const [_sessionModel, setSessionModel] = useState<string | undefined>(undefined);
  const preferredProviderRef = useRef<Provider>('codex');
  const preferredModelRef = useRef<string | undefined>(undefined);
  const [sessionInitialMessage, setSessionInitialMessage] = useState('');
  const [sessionAutoLaunch, setSessionAutoLaunch] = useState(false);
  const [sessionMode, setSessionMode] = useState<ChatUIMode>('text');
  const [chatDialogKey, setChatDialogKey] = useState(0);
  const [sessionInitialSession, setSessionInitialSession] = useState<SessionConversation | null>(
    null
  );
  const [sessionContext, setSessionContext] = useState<string | null>(null);
  const [sessionExampleTagFilter, setSessionExampleTagFilter] = useState<string | string[] | null>(
    null
  );
  const [pendingScenarioLaunch, setPendingScenarioLaunch] = useState<{
    scenario: AgentScenario;
    agentId: string;
    mode: ChatUIMode;
    context: string | null;
  } | null>(null);
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const preferredUIMode = useProviderSettingsStore(state => state.preferredUIMode);
  const markSessionActive = useSessionStreamingStore(state => state.markSessionActive);

  const applyRootAgentContext = useCallback(
    (
      contextId?: RootAgentContextId | null,
      fallbackMessage?: string,
      additionalContext?: string | null
    ) => {
      const { sessionContext, examplePhraseTagFilter, defaultInitialMessage } =
        resolveRootAgentContext(contextId ?? null, additionalContext ?? null);
      setSessionContext(sessionContext);
      setSessionExampleTagFilter(examplePhraseTagFilter ?? null);
      return defaultInitialMessage ?? fallbackMessage ?? '';
    },
    []
  );

  const openBuildAgentDialog = useCallback(async () => {
    try {
      const { provider, model } = await fetchPreferredProvider();
      setSessionProvider(provider);
      setSessionModel(model);
      setSessionAgentId(AGLIT_ASSISTANT_ID);
      applyRootAgentContext(ROOT_AGENT_CONTEXT_IDS.agentBuilder, agentBuilderDefaultPhrase);
      setSessionInitialMessage('');
      setSessionInitialSession(null);
      setSessionAutoLaunch(false);
      setSessionMode('text');
      setChatDialogKey(prev => prev + 1);
      setShowChatDialog(true);
    } catch (error) {
      console.error('❌ [HomePage] Failed to open agent builder:', error);
      setSessionProvider(preferredProviderRef.current);
      setSessionModel(preferredModelRef.current);
      applyRootAgentContext(ROOT_AGENT_CONTEXT_IDS.agentBuilder, agentBuilderDefaultPhrase);
    }
  }, [
    AGLIT_ASSISTANT_ID,
    agentBuilderDefaultPhrase,
    applyRootAgentContext,
    fetchPreferredProvider,
  ]);

  const openBuildTaskDialog = useCallback(async () => {
    try {
      const { provider, model } = await fetchPreferredProvider();
      setSessionProvider(provider);
      setSessionModel(model);
      setSessionAgentId(AGLIT_ASSISTANT_ID);
      applyRootAgentContext(ROOT_AGENT_CONTEXT_IDS.taskBuilder, taskBuilderDefaultPhrase);
      setSessionInitialMessage('');
      setSessionInitialSession(null);
      setSessionAutoLaunch(false);
      setSessionMode('text');
      setChatDialogKey(prev => prev + 1);
      setShowChatDialog(true);
    } catch (error) {
      console.error('❌ [HomePage] Failed to open task builder:', error);
      setSessionProvider(preferredProviderRef.current);
      setSessionModel(preferredModelRef.current);
      applyRootAgentContext(ROOT_AGENT_CONTEXT_IDS.taskBuilder, taskBuilderDefaultPhrase);
    }
  }, [AGLIT_ASSISTANT_ID, applyRootAgentContext, fetchPreferredProvider, taskBuilderDefaultPhrase]);

  const openBuildToolDialog = useCallback(async () => {
    try {
      const { provider, model } = await fetchPreferredProvider();
      setSessionProvider(provider);
      setSessionModel(model);
      setSessionAgentId(AGLIT_ASSISTANT_ID);
      applyRootAgentContext(ROOT_AGENT_CONTEXT_IDS.toolBuilder, toolBuilderDefaultPhrase);
      setSessionInitialMessage('');
      setSessionInitialSession(null);
      setSessionAutoLaunch(false);
      setSessionMode('text');
      setChatDialogKey(prev => prev + 1);
      setShowChatDialog(true);
    } catch (error) {
      console.error('❌ [HomePage] Failed to open tool builder:', error);
      setSessionProvider(preferredProviderRef.current);
      setSessionModel(preferredModelRef.current);
      applyRootAgentContext(ROOT_AGENT_CONTEXT_IDS.toolBuilder, toolBuilderDefaultPhrase);
    }
  }, [AGLIT_ASSISTANT_ID, applyRootAgentContext, fetchPreferredProvider, toolBuilderDefaultPhrase]);

  // Memoized callbacks for ChatDialog to prevent unnecessary re-renders
  const handleSessionClose = useCallback(() => {
    setShowChatDialog(false);
    setSessionInitialMessage('');
    setSessionAutoLaunch(false);
    setSessionInitialSession(null);
    setSessionMode('text');
    setPendingScenarioLaunch(null);
    applyRootAgentContext(null);
  }, [applyRootAgentContext]);

  const handleAutoLaunchComplete = useCallback(() => {
    setSessionAutoLaunch(false);
    setSessionInitialMessage('');
  }, []);

  const enableWindowedVoice = useCallback(
    (
      agentId: string,
      sessionId: string | null,
      options?: {
        agentName?: string;
        introductionPhrases?: string[];
        examplePhraseTagFilter?: string | string[] | null;
        skipMinimize?: boolean;
      }
    ) => {
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                agent: string,
                session: string | null,
                mode: 'text' | 'voice',
                options?: {
                  agentName?: string;
                  introductionPhrases?: string[];
                  examplePhrases?: string[];
                  examplePhraseTagFilter?: string | string[];
                  skipMinimize?: boolean;
                }
              ) => Promise<{ success: boolean }>;
            };
          };
        }
      ).electronAPI;
      if (electronAPI?.avatarMode?.enable) {
        void electronAPI.avatarMode.enable(agentId, sessionId, 'voice', {
          agentName: options?.agentName,
          introductionPhrases: options?.introductionPhrases,
          examplePhraseTagFilter: options?.examplePhraseTagFilter ?? undefined,
          skipMinimize: options?.skipMinimize,
        });
      }
    },
    []
  );

  const handleSessionIdChange = useCallback(
    async (nextSessionId: string | null) => {
      if (!nextSessionId || !pendingScenarioLaunch) {
        return;
      }
      const { agentId, scenario, context } = pendingScenarioLaunch;
      try {
        enableWindowedVoice(agentId, nextSessionId, {
          agentName: scenario.name,
          examplePhraseTagFilter: sessionExampleTagFilter,
          skipMinimize: true,
        });
        markSessionActive(nextSessionId, {
          agentId,
          agentName: scenario.name,
          title: scenario.name,
        });
        await runAgentScenario({
          scenario,
          agentId,
          sessionId: nextSessionId,
          context: context ?? sessionContext,
        });
        toast.success(`Scenario "${scenario.name}" started`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        toast.error(`Failed to start scenario: ${message}`);
      } finally {
        setPendingScenarioLaunch(null);
      }
    },
    [enableWindowedVoice, markSessionActive, pendingScenarioLaunch, sessionContext, sessionExampleTagFilter, toast]
  );

  // Check remote configuration status for all agents using individual status endpoints
  // Use deferred execution to not block initial render
  useEffect(() => {
    if (agents.length === 0) return;

    // Use setTimeout to defer the status checks after the initial render
    const deferredCheck = () => {
      const checkRemoteStatus = async () => {
        try {
          const result = await executeTool({
            toolName: 'p1_agent',
            args: { action: 'statuses' },
            x_aglit_tool_reason: 'UI: Load agent statuses',
          });
          if (!result.success || !result.data) {
            throw new Error(result.error || 'Failed to load agent statuses');
          }

          const agentStatuses = result.data.agentStatuses ?? {};
          const statusMap: Record<string, boolean> = {};
          agents.forEach(agent => {
            statusMap[agent.id] = agentStatuses[agent.id]?.remoteAccessEnabled ?? false;
          });

          setRemoteConfigStatus(statusMap);
        } catch (error) {
          console.error(
            'Failed to check remote status (falling back to individual checks):',
            error
          );

          try {
            const statusMap: Record<string, boolean> = {};
            await Promise.all(
              agents.map(async agent => {
                try {
                  const result = await executeTool({
                    toolName: 'p1_agent',
                    args: { action: 'status', agentId: agent.id },
                    x_aglit_tool_reason: `UI: Load agent status ${agent.id}`,
                  });
                  if (!result.success || !result.data) {
                    throw new Error(result.error || 'Failed to load agent status');
                  }
                  statusMap[agent.id] = result.data.agentStatus?.remoteAccessEnabled ?? false;
                } catch (error) {
                  console.error(`Failed to get status for agent ${agent.id}:`, error);
                  statusMap[agent.id] = false;
                }
              })
            );
            setRemoteConfigStatus(statusMap);
          } catch (fallbackError) {
            console.error('Failed fallback remote status check:', fallbackError);
          }
        }
      };

      checkRemoteStatus();
    };

    // Run the first check after the render is complete
    const initialCheckTimer = setTimeout(deferredCheck, 0);

    // Set up recurring checks every 30 seconds
    const interval = setInterval(deferredCheck, 30000);

    return () => {
      clearTimeout(initialCheckTimer);
      clearInterval(interval);
    };
  }, [agents]);

  const featuredAgents = useMemo(
    () =>
      agents.filter(
        agent => agent.id === AGLIT_ASSISTANT_ID || !agent?.categories?.includes('System')
      ),
    [AGLIT_ASSISTANT_ID, agents]
  );

  useEffect(() => {
    // Defer the provider fetch to not block initial render
    const providerFetchTimer = setTimeout(() => {
      void fetchPreferredProvider();
    }, 0);

    return () => {
      clearTimeout(providerFetchTimer);
    };
  }, [fetchPreferredProvider, setSessionProvider]);

  useEffect(() => {
    if (!pendingNavigation) {
      return;
    }

    applyRootAgentContext(null);
    setSessionAgentId(pendingNavigation.agentId);
    setSessionProvider(pendingNavigation.provider);
    preferredProviderRef.current = pendingNavigation.provider;
    setSessionModel(preferredModelRef.current);
    setSessionInitialSession(pendingNavigation.session);
    setSessionInitialMessage('');
    setSessionAutoLaunch(false);
    setSessionMode('text');
    setChatDialogKey(prev => prev + 1);
    setShowChatDialog(true);
    consumeNavigation();
  }, [applyRootAgentContext, consumeNavigation, pendingNavigation]);

  const handleLaunchAgent = useCallback(
    async (
      agentId: string,
      examplePhrase?: AgentExamplePhrase | string,
      options?: LaunchOptions,
      mode?: ChatUIMode
    ) => {
      // Use preferred mode from settings if no explicit mode is provided
      const effectiveMode = mode ?? preferredUIMode;
      const phraseObject = normalizeExamplePhrase(examplePhrase);
      const starterMessage = phraseObject?.phrase || '';
      const shouldAutoLaunch = Boolean(starterMessage);

      const selectedAgent = agents.find(agent => agent.id === agentId);
      const nextExampleTagFilter =
        options && 'examplePhraseTagFilter' in options
          ? options.examplePhraseTagFilter ?? null
          : agentId !== AGLIT_ASSISTANT_ID
            ? null
            : sessionExampleTagFilter;

      setSessionExampleTagFilter(nextExampleTagFilter ?? null);

      try {
        // Fetch provider BEFORE opening dialog to ensure correct provider is used
        const { provider, model } = await fetchPreferredProvider();
        setSessionProvider(provider);
        setSessionModel(model);
        setSessionMode(effectiveMode);

        analyticsService.trackEvent('agent_launched', {
          agent_id: agentId,
          source: 'home_page',
          timestamp: Date.now(),
          mode: 'session_dialog',
        });

        if (effectiveMode === 'voice') {
          enableWindowedVoice(agentId, null, {
            agentName: selectedAgent?.name,
            introductionPhrases: selectedAgent?.introductionPhrases,
            examplePhraseTagFilter: nextExampleTagFilter,
            skipMinimize: true,
          });
        }

        if (agentId !== AGLIT_ASSISTANT_ID) {
          applyRootAgentContext(null);
        }

        setSessionAgentId(agentId);
        setSessionInitialSession(null);
        setSessionInitialMessage(starterMessage);
        setSessionAutoLaunch(shouldAutoLaunch);
        setChatDialogKey(prev => prev + 1); // Force remount with new key
        setShowChatDialog(true);
      } catch (error) {
        console.error('❌ [HomePage] Failed to open session dialog:', error);
        // Fallback: use current provider ref if fetch fails
        setSessionProvider(preferredProviderRef.current);
        setSessionModel(preferredModelRef.current);
        setSessionMode(effectiveMode);
        if (agentId !== AGLIT_ASSISTANT_ID) {
          applyRootAgentContext(null);
        }
        setSessionAgentId(agentId);
        setSessionInitialSession(null);
        setSessionInitialMessage(starterMessage);
        setSessionAutoLaunch(shouldAutoLaunch);
        setChatDialogKey(prev => prev + 1);
        setShowChatDialog(true);
      }
    },
    [
      AGLIT_ASSISTANT_ID,
      agents,
      applyRootAgentContext,
      enableWindowedVoice,
      fetchPreferredProvider,
      preferredUIMode,
      sessionExampleTagFilter,
    ]
  );

  const handleLaunchScenario = useCallback(
    async (
      agentId: string,
      scenario: AgentScenario,
      _options?: LaunchOptions,
      mode: ChatUIMode = 'voice'
    ) => {
      try {
        const { provider, model } = await fetchPreferredProvider();
        setSessionProvider(provider);
        setSessionModel(model);
      } catch (error) {
        console.error('❌ [HomePage] Failed to resolve preferred provider for scenario:', error);
        setSessionProvider(preferredProviderRef.current);
        setSessionModel(preferredModelRef.current);
      }

      setPendingScenarioLaunch({
        scenario,
        agentId,
        mode,
        context: sessionContext,
      });
      if (mode === 'voice') {
        const selectedAgent = agents.find(a => a.id === agentId);
        enableWindowedVoice(agentId, null, {
          agentName: selectedAgent?.name,
          introductionPhrases: selectedAgent?.introductionPhrases,
          examplePhraseTagFilter: sessionExampleTagFilter,
          skipMinimize: true,
        });
      }
      setSessionAgentId(agentId);
      setSessionMode(mode);
      setSessionInitialSession(null);
      setSessionAutoLaunch(true);
      setSessionInitialMessage(`Run the "${scenario.name}" scenario`);
      setChatDialogKey(prev => prev + 1);
      setShowChatDialog(true);
    },
    [
      agents,
      enableWindowedVoice,
      fetchPreferredProvider,
      preferredModelRef,
      preferredProviderRef,
      sessionContext,
      sessionExampleTagFilter,
    ]
  );

  const handleNavigateToAgent = useCallback(
    (agentId: string) => {
      setCurrentAgent(agentId);
      onNavigateToAgents?.();
    },
    [setCurrentAgent, onNavigateToAgents]
  );

  return (
    <div className="relative flex h-full flex-col overflow-y-auto bg-slate-950 text-slate-100">
      {/* Background gradient matching web app */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-slate-950 via-slate-900/90 to-slate-950" />

      {/* Grid overlay */}
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(rgba(56,189,248,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.03)_1px,transparent_1px)] bg-[size:100px_100px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,#000_70%,transparent_110%)]" />

      {/* Floating particles */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {[...Array(12)].map((_, i) => (
          <div
            key={i}
            className="absolute rounded-full animate-pulse"
            style={{
              width: `${2 + Math.random() * 3}px`,
              height: `${2 + Math.random() * 3}px`,
              background:
                i % 3 === 0
                  ? 'rgba(56, 189, 248, 0.4)'
                  : i % 3 === 1
                    ? 'rgba(37, 99, 235, 0.4)'
                    : 'rgba(147, 197, 253, 0.3)',
              left: `${10 + ((i * 7) % 80)}%`,
              top: `${5 + ((i * 11) % 40)}%`,
              animationDelay: `${i * 0.3}s`,
              animationDuration: `${2 + (i % 3)}s`,
            }}
          />
        ))}
      </div>

      {/* Content Container - centered vertically */}
      <div className="relative z-10 mx-auto flex w-full flex-1 flex-col justify-center max-w-4xl px-4 sm:px-6 py-8">
        {/* Build Something New Section */}
        <section className="mb-8">
          <div className="flex items-center gap-2 mb-4">
            <Sparkles className="h-4 w-4 text-sky-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-50">
                {HOME_PAGE_COPY.buildSection.title}
              </h2>
              <p className="text-xs text-slate-400">{HOME_PAGE_COPY.buildSection.subtitle}</p>
            </div>
          </div>
          <div className="grid gap-3 max-w-2xl sm:grid-cols-2 lg:grid-cols-3">
            {/* Build Agents Card */}
            <button
              type="button"
              onClick={openBuildAgentDialog}
              className="group flex flex-1 flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 p-3 text-left transition hover:border-sky-400/45 hover:bg-slate-950/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
            >
              <div className="flex items-center gap-2 mb-1.5">
                <Bot className="h-3.5 w-3.5 text-slate-50" />
                <span className="text-xs font-semibold text-slate-50">
                  {BUILDER_SHORTCUT_COPY['build-agents'].title}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mb-2 line-clamp-2">
                {BUILDER_SHORTCUT_COPY['build-agents'].description}
              </p>
              <div className="mt-auto inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100">
                <span>{t('home.build')}</span>
                <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
              </div>
            </button>

            {/* Build Tools Card */}
            <button
              type="button"
              onClick={openBuildToolDialog}
              className="group flex flex-1 flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 p-3 text-left transition hover:border-sky-400/45 hover:bg-slate-950/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
            >
              <div className="flex items-center gap-2 mb-1.5">
                <Wrench className="h-3.5 w-3.5 text-slate-50" />
                <span className="text-xs font-semibold text-slate-50">
                  {BUILDER_SHORTCUT_COPY['build-tools'].title}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mb-2 line-clamp-2">
                {BUILDER_SHORTCUT_COPY['build-tools'].description}
              </p>
              <div className="mt-auto inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100">
                <span>{t('home.build')}</span>
                <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
              </div>
            </button>

            {/* Build Tasks Card */}
            <button
              type="button"
              onClick={openBuildTaskDialog}
              className="group flex flex-1 flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 p-3 text-left transition hover:border-sky-400/45 hover:bg-slate-950/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
            >
              <div className="flex items-center gap-2 mb-1.5">
                <CalendarClock className="h-3.5 w-3.5 text-slate-50" />
                <span className="text-xs font-semibold text-slate-50">
                  {BUILDER_SHORTCUT_COPY['build-tasks'].title}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mb-2 line-clamp-2">
                {BUILDER_SHORTCUT_COPY['build-tasks'].description}
              </p>
              <div className="mt-auto inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100">
                <span>{t('home.build')}</span>
                <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
              </div>
            </button>
          </div>
        </section>

        {/* Your Agents Section */}
        <section>
          <div className="flex items-center gap-2 mb-4">
            <Sparkles className="h-4 w-4 text-sky-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-50">
                {HOME_PAGE_COPY.agentsSection.title}
              </h2>
              <p className="text-xs text-slate-400">{HOME_PAGE_COPY.agentsSection.subtitle}</p>
            </div>
          </div>
          {featuredAgents.length === 0 ? (
            <div className="flex min-h-[160px] w-full items-center justify-center rounded-xl border border-slate-800/60 bg-slate-900/70 p-5 text-center text-xs text-slate-400">
              <div className="space-y-2 max-w-sm">
                <p>{HOME_PAGE_COPY.emptyAgents.title}</p>
                <p className="text-[11px] text-slate-500">
                  {HOME_PAGE_COPY.emptyAgents.description}
                </p>
                <button
                  type="button"
                  onClick={onNavigateToAgents}
                  className="inline-flex items-center gap-2 rounded-md bg-blue-600/20 px-3 py-1.5 text-xs font-medium text-blue-100 shadow-sm transition hover:bg-blue-600/30"
                >
                  {t('home.emptyAgents.buildFirst')}
                  <span aria-hidden>→</span>
                </button>
              </div>
            </div>
          ) : featuredAgents.length <= 3 ? (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {featuredAgents.map(agent => (
                <AgentCard
                  key={agent.id}
                  agent={agent}
                  onLaunchAgent={handleLaunchAgent}
                  onLaunchScenario={handleLaunchScenario}
                  onNavigateToAgent={handleNavigateToAgent}
                  examplePhraseTagFilter={agent.id === AGLIT_ASSISTANT_ID ? 'hero' : undefined}
                  defaultDescription={t('home.defaultAgentDescription')}
                />
              ))}
            </div>
          ) : (
            <div className="flex gap-4 overflow-x-auto pb-2 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-transparent">
              {featuredAgents.map(agent => (
                <div key={agent.id} className="w-72 flex-shrink-0">
                  <AgentCard
                    agent={agent}
                    onLaunchAgent={handleLaunchAgent}
                    onLaunchScenario={handleLaunchScenario}
                    onNavigateToAgent={handleNavigateToAgent}
                    examplePhraseTagFilter={agent.id === AGLIT_ASSISTANT_ID ? 'hero' : undefined}
                    defaultDescription={t('home.defaultAgentDescription')}
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Anywhere Access Banner */}
        <section className="mt-8 pt-6 border-t border-slate-800/50">
          <button
            type="button"
            onClick={() => openSettings()}
            className="w-full text-left flex items-center gap-4 rounded-xl border border-sky-400/20 bg-gradient-to-r from-slate-900/80 via-slate-900/60 to-slate-900/80 px-5 py-4 transition hover:border-sky-400/40 hover:bg-slate-900/90 cursor-pointer"
          >
            <div className="flex-shrink-0 flex items-center justify-center w-10 h-10 rounded-full bg-sky-500/20 border border-sky-400/30">
              <Globe className="h-5 w-5 text-sky-400" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm text-slate-200 leading-relaxed">
                {t('home.anywhereAccess.enablePrompt')}
              </p>
              <p className="text-xs text-slate-400 mt-1 flex items-center gap-1.5">
                <Smartphone className="h-3 w-3" />
                <a
                  href="https://apps.apple.com/us/app/aglit-ai/id6754395814"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sky-400 hover:text-sky-300 underline underline-offset-2"
                  onClick={e => e.stopPropagation()}
                >
                  {t('home.anywhereAccess.downloadApp')}
                </a>{' '}
                {t('home.anywhereAccess.bestExperience')}
              </p>
            </div>
          </button>
        </section>
      </div>

      {/* ChatDialog intentionally not rendered in main app; windowed overlay handles chat UI */}
    </div>
  );
}
