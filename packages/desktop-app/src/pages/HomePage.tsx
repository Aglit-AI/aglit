import analyticsService from '@/analytics';
import { ToolTypeSelectionDialog } from '@/components/ToolTypeSelectionDialog';
import { ChatDialog } from '@/components/chat/dialog/ChatDialog';
import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import api from '@/hooks/api';
import type { Agent } from '@/stores/agentStore';
import { useAgentStore } from '@/stores/agentStore';
import { useSessionNavigationStore } from '@/stores/sessionNavigationStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { fetchProviderSettings } from '@/utils/providerSettings';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '@/utils/rootAgentContext';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { normalizeExamplePhrase } from '@aglit-ai/types';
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
  Smartphone,
  Sparkles,
  Wrench,
} from 'lucide-react';

const AGLIT_ASSISTANT_ID = ROOT_AGENT_ID;

const TOOL_BUILDER_CONTEXT_IDS: Record<ToolBuilderType, RootAgentContextId> = {
  browser: ROOT_AGENT_CONTEXT_IDS.toolBuilderBrowser,
  shell: ROOT_AGENT_CONTEXT_IDS.toolBuilderShell,
  app: ROOT_AGENT_CONTEXT_IDS.toolBuilderApp,
  mcp: ROOT_AGENT_CONTEXT_IDS.toolBuilderMcp,
};

type ToolBuilderType = 'browser' | 'shell' | 'app' | 'mcp';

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
  onNavigateToAgent,
  examplePhraseTagFilter,
}: {
  agent: Agent;
  onLaunchAgent: (
    agentId: string,
    examplePhrase?: AgentExamplePhrase | string,
    options?: LaunchOptions
  ) => void;
  onNavigateToAgent: (agentId: string) => void;
  examplePhraseTagFilter?: string | string[] | null;
}) {
  const trimmedDescription = agent.shortDescription?.trim() || agent.description?.trim();
  const displayDescription = trimmedDescription
    ? `${trimmedDescription.slice(0, 160)}${trimmedDescription.length > 160 ? '…' : ''}`
    : 'Ready to help anywhere you need it.';

  const launchOptions = useMemo<LaunchOptions | undefined>(() => {
    if (typeof examplePhraseTagFilter === 'undefined') {
      return undefined;
    }
    return { examplePhraseTagFilter };
  }, [examplePhraseTagFilter]);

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
      <button
        type="button"
        onClick={() => onLaunchAgent(agent.id, undefined, launchOptions)}
        className="mt-5 inline-flex items-center justify-center gap-2 rounded-2xl border border-blue-400/40 bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 px-4 py-2 text-sm font-semibold text-white shadow-[0_10px_25px_-12px_rgba(37,99,235,0.7)] transition hover:border-blue-300/60 hover:shadow-[0_14px_28px_-14px_rgba(37,99,235,0.8)]"
      >
        Launch
        <Sparkles size={14} />
      </button>
    </article>
  );
});

export function HomePage({ onNavigateToAgents }: HomePageProps) {
  usePerformanceMonitor('HomePage');
  useWhyDidYouUpdate('HomePage', { onNavigateToAgents });

  const agentBuilderDefaultPhrase = useMemo(() => {
    const context = resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.agentBuilder);
    return context.defaultInitialMessage || 'Build an agent for me';
  }, []);
  const taskBuilderDefaultPhrase = useMemo(() => {
    const context = resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.taskBuilder);
    return context.defaultInitialMessage || 'Create an automated task for me';
  }, []);
  const agents = useAgentStore(state => state.agents);
  const setCurrentAgent = useAgentStore(state => state.setCurrentAgent);
  const openSettings = useSettingsStore(state => state.openSettings);
  const [_remoteConfigStatus, setRemoteConfigStatus] = useState<Record<string, boolean>>({});
  const fetchPreferredProvider = useCallback(async (): Promise<{
    provider: Provider;
    model: string | null;
  }> => {
    try {
      const { provider, model } = await fetchProviderSettings();

      if (preferredProviderRef.current !== provider) {
        preferredProviderRef.current = provider;
        setSessionProvider(provider);
      }

      if (preferredModelRef.current !== model) {
        preferredModelRef.current = model;
        setSessionModel(model);
      }

      return { provider, model };
    } catch (error) {
      console.error('❌ [HomePage] Failed to resolve preferred provider:', error);
      return {
        provider: preferredProviderRef.current,
        model: preferredModelRef.current,
      };
    }
  }, []);
  const [showToolTypeDialog, setShowToolTypeDialog] = useState(false);
  const openBuildToolDialog = useCallback(() => {
    setShowToolTypeDialog(true);
  }, []);
  const [showChatDialog, setShowChatDialog] = useState(false);
  const [sessionAgentId, setSessionAgentId] = useState('');
  const [sessionProvider, setSessionProvider] = useState<Provider>('codex');
  const [sessionModel, setSessionModel] = useState<string | null>(null);
  const preferredProviderRef = useRef<Provider>('codex');
  const preferredModelRef = useRef<string | null>(null);
  const [sessionInitialMessage, setSessionInitialMessage] = useState('');
  const [sessionAutoLaunch, setSessionAutoLaunch] = useState(false);
  const [chatDialogKey, setChatDialogKey] = useState(0);
  const [sessionInitialSession, setSessionInitialSession] = useState<SessionConversation | null>(
    null
  );
  const [sessionContext, setSessionContext] = useState<string | null>(null);
  const [sessionExampleTagFilter, setSessionExampleTagFilter] = useState<string | string[] | null>(
    null
  );
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);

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
      setChatDialogKey(prev => prev + 1);
      setShowChatDialog(true);
      console.log('openBuildAgentDialog', { agentId: AGLIT_ASSISTANT_ID, sessionContext });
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
      setChatDialogKey(prev => prev + 1);
      setShowChatDialog(true);
      console.log('openBuildTaskDialog', { agentId: AGLIT_ASSISTANT_ID, sessionContext });
    } catch (error) {
      console.error('❌ [HomePage] Failed to open task builder:', error);
      setSessionProvider(preferredProviderRef.current);
      setSessionModel(preferredModelRef.current);
      applyRootAgentContext(ROOT_AGENT_CONTEXT_IDS.taskBuilder, taskBuilderDefaultPhrase);
    }
  }, [AGLIT_ASSISTANT_ID, applyRootAgentContext, fetchPreferredProvider, taskBuilderDefaultPhrase]);

  const handleToolBuilderSelection = useCallback(
    async (type: ToolBuilderType) => {
      setShowToolTypeDialog(false);
      const contextId = TOOL_BUILDER_CONTEXT_IDS[type];

      try {
        const { provider, model } = await fetchPreferredProvider();
        setSessionProvider(provider);
        setSessionModel(model);
      } catch (error) {
        console.error(
          '❌ [HomePage] Failed to resolve provider for tool builder selection:',
          error
        );
        setSessionProvider(preferredProviderRef.current);
        setSessionModel(preferredProviderRef.current);
      }

      setSessionAgentId(AGLIT_ASSISTANT_ID);
      applyRootAgentContext(contextId, 'Help me build a tool');
      setSessionInitialSession(null);
      setSessionInitialMessage('');
      setSessionAutoLaunch(false);
      setChatDialogKey(prev => prev + 1);
      setShowChatDialog(true);
      console.log('handleToolBuilderSelection', { type, contextId });
    },
    [AGLIT_ASSISTANT_ID, applyRootAgentContext, fetchPreferredProvider]
  );

  // Memoized callbacks for ChatDialog to prevent unnecessary re-renders
  const handleSessionClose = useCallback(() => {
    setShowChatDialog(false);
    setSessionInitialMessage('');
    setSessionAutoLaunch(false);
    setSessionInitialSession(null);
    applyRootAgentContext(null);
  }, [applyRootAgentContext]);

  const handleAutoLaunchComplete = useCallback(() => {
    setSessionAutoLaunch(false);
    setSessionInitialMessage('');
  }, []);

  // Check remote configuration status for all agents using individual status endpoints
  // Use deferred execution to not block initial render
  useEffect(() => {
    if (agents.length === 0) return;

    // Use setTimeout to defer the status checks after the initial render
    const deferredCheck = () => {
      const checkRemoteStatus = async () => {
        try {
          // Batch API call to get all agent statuses at once instead of individual calls
          // This reduces N HTTP requests to 1, dramatically improving load time
          const allStatuses = await api.call<Record<string, { remoteAccessEnabled: boolean }>>({
            method: 'GET',
            path: `/agents/statuses`,
          });

          const statusMap: Record<string, boolean> = {};
          agents.forEach(agent => {
            statusMap[agent.id] = allStatuses[agent.id]?.remoteAccessEnabled ?? false;
          });

          setRemoteConfigStatus(statusMap);
        } catch (error) {
          console.error(
            'Failed to check remote status (falling back to individual checks):',
            error
          );

          // Fallback to individual checks if batch endpoint doesn't exist yet
          try {
            const statusMap: Record<string, boolean> = {};
            await Promise.all(
              agents.map(async agent => {
                try {
                  const status = await api.call<{
                    remoteAccessEnabled: boolean;
                  }>({
                    method: 'GET',
                    path: `/agents/${agent.id}/status`,
                  });
                  statusMap[agent.id] = status.remoteAccessEnabled;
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
    setChatDialogKey(prev => prev + 1);
    setShowChatDialog(true);
    consumeNavigation();
  }, [applyRootAgentContext, consumeNavigation, pendingNavigation]);

  const handleLaunchAgent = useCallback(
    async (
      agentId: string,
      examplePhrase?: AgentExamplePhrase | string,
      options?: LaunchOptions
    ) => {
      const phraseObject = normalizeExamplePhrase(examplePhrase);
      const starterMessage = phraseObject?.phrase || '';
      const shouldAutoLaunch = Boolean(starterMessage);

      if (options && 'examplePhraseTagFilter' in options) {
        setSessionExampleTagFilter(options.examplePhraseTagFilter ?? null);
      } else if (agentId !== AGLIT_ASSISTANT_ID) {
        setSessionExampleTagFilter(null);
      }

      try {
        // Fetch provider BEFORE opening dialog to ensure correct provider is used
        const { provider, model } = await fetchPreferredProvider();
        setSessionProvider(provider);
        setSessionModel(model);

        analyticsService.trackEvent('agent_launched', {
          agent_id: agentId,
          source: 'home_page',
          timestamp: Date.now(),
          mode: 'session_dialog',
        });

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
    [AGLIT_ASSISTANT_ID, applyRootAgentContext, fetchPreferredProvider]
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
      <div className="pointer-events-none absolute inset-x-0 top-[-30%] h-[480px] bg-[radial-gradient(ellipse_at_center,rgba(56,189,248,0.25),transparent_65%)] opacity-50 blur-3xl" />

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
                <span>Build</span>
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
                <span>Build</span>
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
                <span>Build</span>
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
                  Build your first agent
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
                  onNavigateToAgent={handleNavigateToAgent}
                  examplePhraseTagFilter={
                    agent.id === AGLIT_ASSISTANT_ID ? ('hero' as const) : undefined
                  }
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
                    onNavigateToAgent={handleNavigateToAgent}
                    examplePhraseTagFilter={
                      agent.id === AGLIT_ASSISTANT_ID ? ('hero' as const) : undefined
                    }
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
            onClick={openSettings}
            className="w-full text-left flex items-center gap-4 rounded-xl border border-sky-400/20 bg-gradient-to-r from-slate-900/80 via-slate-900/60 to-slate-900/80 px-5 py-4 transition hover:border-sky-400/40 hover:bg-slate-900/90 cursor-pointer"
          >
            <div className="flex-shrink-0 flex items-center justify-center w-10 h-10 rounded-full bg-sky-500/20 border border-sky-400/30">
              <Globe className="h-5 w-5 text-sky-400" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm text-slate-200 leading-relaxed">
                Enable <span className="font-semibold text-sky-300">Anywhere Access</span> to use
                Aglit Assistant and all your agents from mobile and web.
              </p>
              <p className="text-xs text-slate-400 mt-1 flex items-center gap-1.5">
                <Smartphone className="h-3 w-3" />
                Download the mobile app for the best experience.
              </p>
            </div>
          </button>
        </section>
      </div>

      <ToolTypeSelectionDialog
        isOpen={showToolTypeDialog}
        onClose={() => setShowToolTypeDialog(false)}
        onSelectType={handleToolBuilderSelection}
      />

      {/* Session Dialog */}
      {showChatDialog && Boolean(sessionAgentId) && (
        <ChatDialog
          key={chatDialogKey}
          isOpen={showChatDialog && Boolean(sessionAgentId)}
          onClose={handleSessionClose}
          agentId={sessionAgentId}
          provider={sessionProvider}
          defaultModel={sessionModel}
          initialMessage={sessionInitialMessage}
          autoLaunch={sessionAutoLaunch}
          onAutoLaunchComplete={handleAutoLaunchComplete}
          initialSession={sessionInitialSession}
          sessionContext={sessionContext}
          examplePhraseTagFilter={sessionExampleTagFilter || undefined}
        />
      )}
    </div>
  );
}
