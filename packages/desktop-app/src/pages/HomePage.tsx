import analyticsService from '@/analytics';
import { ToolTypeSelectionDialog } from '@/components/ToolTypeSelectionDialog';
import { SessionDialog } from '@/components/session-viewer/session-dialog/SessionDialog';
import { ROOT_AGENT_ID } from '@/components/session-viewer/session-dialog/types';
import api from '@/hooks/api';
import type { Agent } from '@/stores/agentStore';
import { useAgentStore } from '@/stores/agentStore';
import { useSessionNavigationStore } from '@/stores/sessionNavigationStore';
import { getAssetPath } from '@/utils/assets';
import {
  ExamplePhraseWithTags,
  filterExamplePhrasesByTags,
  normalizeExamplePhrase,
  normalizeExamplePhraseList,
} from '@/utils/examplePhraseUtils';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { fetchProviderSettings } from '@/utils/providerSettings';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '@/utils/rootAgentContext';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  AgentExamplePhrase,
  Provider,
  RootAgentContextId,
  SessionConversation,
} from '@aglit-ai/types';
import { Sparkles } from 'lucide-react';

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

// Carousel component for example phrases - Memoized to prevent unnecessary re-renders
type LaunchOptions = {
  examplePhraseTagFilter?: string | string[] | null;
};

const ExamplePhraseCarousel = memo(function ExamplePhraseCarousel({
  phrases,
  onPhraseClick,
  variant = 'default',
}: {
  phrases?: ExamplePhraseWithTags[];
  onPhraseClick?: (phrase: AgentExamplePhrase) => void;
  variant?: 'default' | 'hero';
}) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isVisible, setIsVisible] = useState(true);

  useEffect(() => {
    // Reset carousel to the start when the phrase list changes
    setCurrentIndex(0);
    setIsVisible(true);
  }, [phrases]);

  useEffect(() => {
    if (!phrases || phrases.length <= 1) return;

    let visibilityTimeout: ReturnType<typeof setTimeout> | null = null;
    const interval = setInterval(() => {
      setIsVisible(false);
      visibilityTimeout = setTimeout(() => {
        setCurrentIndex(prev => (prev + 1) % phrases.length);
        setIsVisible(true);
      }, 400);
    }, 8000);

    return () => {
      clearInterval(interval);
      if (visibilityTimeout) {
        clearTimeout(visibilityTimeout);
      }
    };
  }, [phrases]);

  if (!phrases || phrases.length === 0) return null;

  const currentPhrase = phrases?.[currentIndex];
  const normalizedPhrase = (currentPhrase?.phrase ?? '').trim();
  const displayPhrase = normalizedPhrase
    ? normalizedPhrase.charAt(0).toUpperCase() + normalizedPhrase.slice(1)
    : '';

  const isHero = variant === 'hero';
  const containerClasses = isHero
    ? `relative w-full transition-all duration-500 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1'}`
    : `text-left overflow-hidden w-full transition-all duration-400 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1'}`;

  const MAX_DISPLAY_LENGTH = 60;
  const truncatedPhrase =
    displayPhrase.length > MAX_DISPLAY_LENGTH
      ? `${displayPhrase.slice(0, MAX_DISPLAY_LENGTH).trimEnd()}…`
      : displayPhrase;

  const textClasses = isHero
    ? 'text-xs italic text-blue-200/90 cursor-pointer hover:text-blue-100 hover:underline text-left w-full'
    : 'text-xs italic text-blue-200/70 cursor-pointer hover:text-blue-200 hover:underline line-clamp-2 w-full text-left';

  return (
    <div className={containerClasses}>
      <button
        type="button"
        onClick={() => {
          if (currentPhrase && currentPhrase.phrase && onPhraseClick) {
            onPhraseClick(currentPhrase);
          }
        }}
        className={`${textClasses} focus:outline-none transition-colors duration-300`}
      >
        “{truncatedPhrase}”
      </button>
    </div>
  );
});

// Memoized agent card to prevent unnecessary re-renders during scroll
const AgentCard = memo(function AgentCard({
  agent,
  onLaunchAgent,
  onNavigateToAgent,
  onPhraseClick,
  examplePhraseTagFilter,
  examplePhraseVariant = 'default',
}: {
  agent: Agent;
  onLaunchAgent: (
    agentId: string,
    examplePhrase?: AgentExamplePhrase | string,
    options?: LaunchOptions
  ) => void;
  onNavigateToAgent: (agentId: string) => void;
  onPhraseClick: (agentId: string, phrase: AgentExamplePhrase, options?: LaunchOptions) => void;
  examplePhraseTagFilter?: string | string[] | null;
  examplePhraseVariant?: 'default' | 'hero';
}) {
  const initials = (agent.name || 'Agent')
    .split(' ')
    .map((part: string) => part.charAt(0))
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const trimmedDescription = agent.shortDescription?.trim();
  const displayDescription = trimmedDescription
    ? `${trimmedDescription.slice(0, 160)}${trimmedDescription.length > 160 ? '…' : ''}`
    : 'No description provided yet.';

  const normalizedExamplePhrases = useMemo(
    () => normalizeExamplePhraseList(agent.examplePhrases as any),
    [agent.examplePhrases]
  );

  const launchOptions = useMemo<LaunchOptions | undefined>(() => {
    if (typeof examplePhraseTagFilter === 'undefined') {
      return undefined;
    }
    return { examplePhraseTagFilter };
  }, [examplePhraseTagFilter]);

  const carouselPhrases = useMemo(() => {
    if (!examplePhraseTagFilter) {
      return normalizedExamplePhrases;
    }
    return filterExamplePhrasesByTags(normalizedExamplePhrases, examplePhraseTagFilter);
  }, [examplePhraseTagFilter, normalizedExamplePhrases]);

  const handleCardPhraseClick = useCallback(
    (phrase: AgentExamplePhrase) => {
      onPhraseClick(agent.id, phrase, launchOptions);
    },
    [agent.id, launchOptions, onPhraseClick]
  );

  return (
    <article
      key={agent.id}
      className="group relative flex min-w-[300px] sm:min-w-[320px] max-w-[360px] flex-1 basis-[300px] snap-start rounded-2xl p-[1px] transition duration-300 hover:-translate-y-1 h-[220px]"
    >
      <span
        className="absolute inset-0 rounded-3xl bg-gradient-to-br from-blue-500/30 via-slate-700/30 to-cyan-500/30"
        aria-hidden
      />
      {/* Radial glow effect around entire card */}
      <div className="relative flex h-full w-full flex-col justify-between rounded-[1.45rem] border border-blue-400/20 bg-slate-800/80 backdrop-blur-xl p-5 shadow-sm">
        <div className="flex items-center gap-3">
          {agent.picture ? (
            <img
              src={agent.picture}
              alt={agent.name}
              loading="eager"
              className="w-11 h-11 rounded-lg object-cover shadow-sm flex-shrink-0"
            />
          ) : (
            <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg bg-cyan-500/20 text-base font-semibold text-cyan-300 border border-cyan-400/30">
              {initials}
            </div>
          )}
          <div className="flex flex-1 flex-col gap-0.5 min-w-0">
            <button
              type="button"
              onClick={() => onNavigateToAgent(agent.id)}
              className="text-lg font-semibold text-white leading-tight text-left hover:text-blue-200 transition-colors cursor-pointer focus:outline-none focus:text-blue-200"
            >
              {agent.name}
            </button>
            {/* Example phrase carousel */}
            <ExamplePhraseCarousel
              phrases={carouselPhrases}
              onPhraseClick={handleCardPhraseClick}
              variant={examplePhraseVariant}
            />
          </div>
        </div>

        <p className="text-sm leading-relaxed text-blue-100/80 line-clamp-3 mt-1">
          {displayDescription}
        </p>

        {/* Launch buttons footer */}
        <div className="flex">
          <button
            type="button"
            onClick={() => onLaunchAgent(agent.id, undefined, launchOptions)}
            className="flex-1 group inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-3 py-2.5 text-sm font-bold text-white shadow-[0_0_20px_rgba(59,130,246,0.3)] hover:shadow-[0_0_40px_rgba(59,130,246,0.6)] hover:scale-105 transition-all duration-300"
          >
            <Sparkles size={14} />
            <span>Launch</span>
          </button>
        </div>
      </div>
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
    return context.defaultInitialMessage || 'Help me build a task';
  }, []);

  const agents = useAgentStore(state => state.agents);
  const setCurrentAgent = useAgentStore(state => state.setCurrentAgent);
  const rootAgent = useMemo(() => agents.find(agent => agent.id === AGLIT_ASSISTANT_ID), [agents]);
  const assistantName = rootAgent?.name?.trim() || 'Aglit Assistant';
  const [remoteConfigStatus, setRemoteConfigStatus] = useState<Record<string, boolean>>({});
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
  const [showSessionDialog, setShowSessionDialog] = useState(false);
  const [sessionAgentId, setSessionAgentId] = useState('');
  const [sessionProvider, setSessionProvider] = useState<Provider>('codex');
  const [sessionModel, setSessionModel] = useState<string | null>(null);
  const preferredProviderRef = useRef<Provider>('codex');
  const preferredModelRef = useRef<string | null>(null);
  const [sessionInitialMessage, setSessionInitialMessage] = useState('');
  const [sessionAutoLaunch, setSessionAutoLaunch] = useState(false);
  const [sessionDialogKey, setSessionDialogKey] = useState(0);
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
      setSessionDialogKey(prev => prev + 1);
      setShowSessionDialog(true);
      console.log('openBuildTaskDialog', { agentId: AGLIT_ASSISTANT_ID });
    } catch (error) {
      console.error('❌ [HomePage] Failed to open task builder:', error);
      setSessionProvider(preferredProviderRef.current);
      setSessionModel(preferredModelRef.current);
      applyRootAgentContext(ROOT_AGENT_CONTEXT_IDS.taskBuilder, taskBuilderDefaultPhrase);
    }
  }, [AGLIT_ASSISTANT_ID, applyRootAgentContext, fetchPreferredProvider, taskBuilderDefaultPhrase]);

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
      setSessionDialogKey(prev => prev + 1);
      setShowSessionDialog(true);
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
      setSessionDialogKey(prev => prev + 1);
      setShowSessionDialog(true);
      console.log('handleToolBuilderSelection', { type, contextId });
    },
    [AGLIT_ASSISTANT_ID, applyRootAgentContext, fetchPreferredProvider]
  );

  // Memoized callbacks for SessionDialog to prevent unnecessary re-renders
  const handleSessionClose = useCallback(() => {
    setShowSessionDialog(false);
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
    setSessionDialogKey(prev => prev + 1);
    setShowSessionDialog(true);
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
        setSessionDialogKey(prev => prev + 1); // Force remount with new key
        setShowSessionDialog(true);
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
        setSessionDialogKey(prev => prev + 1);
        setShowSessionDialog(true);
      }
    },
    [AGLIT_ASSISTANT_ID, applyRootAgentContext, fetchPreferredProvider]
  );

  const handlePhraseClick = useCallback(
    (agentId: string, phrase: AgentExamplePhrase, options?: LaunchOptions) => {
      void handleLaunchAgent(agentId, phrase, options).catch(error => {
        console.error('Failed to handle phrase click:', error);
      });
    },
    [handleLaunchAgent]
  );
  const handleOpenAssistant = useCallback(() => {
    setSessionContext(null);
    void handleLaunchAgent(AGLIT_ASSISTANT_ID, undefined, { examplePhraseTagFilter: 'help' });
  }, [handleLaunchAgent]);

  const handleNavigateToAgent = useCallback(
    (agentId: string) => {
      setCurrentAgent(agentId);
      onNavigateToAgents?.();
    },
    [setCurrentAgent, onNavigateToAgents]
  );

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 dark:from-slate-950 dark:via-slate-900 dark:to-neutral-950">
      {/* Epic animated mesh background - Fixed position for smooth scrolling */}
      <div
        className="fixed inset-0 overflow-hidden pointer-events-none"
        style={{ willChange: 'transform' }}
      >
        {/* Large animated orbs */}
        <div
          className="absolute top-0 left-1/4 w-[800px] h-[800px] bg-blue-500/30 dark:bg-blue-500/30 rounded-full blur-[150px] animate-pulse"
          style={{ transform: 'translateZ(0)' }}
        ></div>
        <div
          className="absolute bottom-0 right-1/4 w-[700px] h-[700px] bg-slate-700/30 dark:bg-slate-700/30 rounded-full blur-[150px] animate-pulse"
          style={{ animationDelay: '1s', transform: 'translateZ(0)' }}
        ></div>
        <div
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[900px] h-[900px] bg-sky-500/20 dark:bg-sky-500/20 rounded-full blur-[180px] animate-pulse"
          style={{ animationDelay: '2s', transform: 'translateZ(0)' }}
        ></div>

        {/* Additional accent orbs */}
        <div
          className="absolute top-1/4 right-1/3 w-[400px] h-[400px] bg-cyan-500/20 dark:bg-cyan-500/20 rounded-full blur-[120px] animate-pulse"
          style={{ animationDelay: '1.5s', transform: 'translateZ(0)' }}
        ></div>
        <div
          className="absolute bottom-1/4 left-1/3 w-[500px] h-[500px] bg-blue-600/20 dark:bg-blue-600/20 rounded-full blur-[140px] animate-pulse"
          style={{ animationDelay: '2.5s', transform: 'translateZ(0)' }}
        ></div>
      </div>

      {/* Animated grid overlay - Fixed position */}
      <div
        className="fixed inset-0 bg-[linear-gradient(rgba(56,189,248,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.03)_1px,transparent_1px)] bg-[size:100px_100px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,#000_70%,transparent_110%)] animate-pulse pointer-events-none"
        style={{ animationDuration: '4s', transform: 'translateZ(0)' }}
      ></div>

      {/* Content Container - Centered */}
      <div className="relative z-10 mx-auto flex w-full flex-1 flex-col items-center justify-center max-w-6xl">
        {/* Hero Section */}
        <div className="mx-auto flex flex-col items-center justify-center gap-4 px-6 sm:px-8 lg:px-12 py-8">
          <div className="text-center space-y-4 w-full max-w-5xl">
            {/* Epic Badge */}
            <div className="inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-blue-500/20 via-slate-800/20 to-blue-500/20 border border-blue-400/40 px-4 py-2 backdrop-blur-2xl shadow-[0_0_40px_rgba(56,189,248,0.3)] hover:shadow-[0_0_80px_rgba(56,189,248,0.6)] transition-all duration-500 group opacity-0 animate-fade-in-up animate-float hover:scale-110">
              <img
                src={getAssetPath('logo.png')}
                alt="Aglit AI"
                className="h-4 w-4 brightness-0 invert group-hover:scale-125 group-hover:rotate-[360deg] transition-all duration-700"
              />
              <span className="text-xs font-bold uppercase tracking-[0.4em] bg-gradient-to-r from-blue-200 via-cyan-200 to-slate-300 bg-clip-text text-transparent animate-gradient bg-[length:200%_auto]">
                Aglit AI
              </span>
            </div>

            {/* Compact Headline */}
            <div className="space-y-2" style={{ overflow: 'visible' }}>
              <h1
                className="mx-auto flex w-full max-w-5xl flex-nowrap items-baseline justify-center whitespace-nowrap text-center font-black leading-[1.05] tracking-tight sm:tracking-tighter px-4"
                style={{ fontSize: 'clamp(0.6rem, 4vw, 4.5rem)', overflow: 'visible' }}
              >
                <span
                  className="inline-flex pr-[0.08em] text-transparent bg-clip-text bg-gradient-to-r from-white via-blue-100 to-white opacity-0 animate-fade-in-up drop-shadow-[0_0_30px_rgba(255,255,255,0.5)]"
                  style={{ animationDelay: '0.1s' }}
                >
                  Build agents in
                </span>
                <span
                  className="relative inline-block mx-[0.04em] opacity-0 animate-fade-in-up"
                  style={{ animationDelay: '0.3s' }}
                >
                  {/* Main text with animated gradient and natural glow */}
                  <span
                    className="relative px-[0.12em] text-transparent bg-clip-text bg-gradient-to-r from-blue-400 via-cyan-300 to-sky-400 animate-gradient bg-[length:200%_auto] hover:scale-105 transition-transform duration-300"
                    style={{
                      filter:
                        'drop-shadow(0 0 40px rgba(56, 189, 248, 0.5)) drop-shadow(0 0 20px rgba(56, 189, 248, 0.4))',
                    }}
                  >
                    minutes
                  </span>
                </span>
                <span
                  className="inline-flex pl-[0.08em] text-transparent bg-clip-text bg-gradient-to-r from-white via-slate-100 to-white opacity-0 animate-fade-in-up drop-shadow-[0_0_30px_rgba(255,255,255,0.5)]"
                  style={{ animationDelay: '0.5s' }}
                >
                  <span className="px-[0.1em]">not months</span>
                </span>
              </h1>

              <p
                className="mx-auto w-full max-w-5xl whitespace-nowrap text-center text-blue-100/90 leading-relaxed font-light pt-1 opacity-0 animate-fade-in-up"
                style={{ animationDelay: '0.7s', fontSize: 'clamp(0.65rem, 1.8vw, 1.125rem)' }}
              >
                <span className="inline-block bg-gradient-to-r from-cyan-300 to-blue-300 bg-clip-text text-transparent font-bold pb-1">
                  One click. Production-ready AI agents that you can use anywhere.
                </span>
              </p>

              {/* CTA Buttons */}
              <div
                className="flex flex-wrap items-center justify-center gap-3 pt-3 opacity-0 animate-fade-in-up"
                style={{ animationDelay: '0.9s' }}
              >
                <button
                  type="button"
                  onClick={openBuildAgentDialog}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 text-sm font-bold text-white shadow-[0_0_60px_rgba(59,130,246,0.6)] hover:shadow-[0_0_100px_rgba(59,130,246,1)] hover:scale-110 transition-all duration-500"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-700" />
                  <span className="tracking-wide">Build an Agent</span>
                </button>

                {/* Temporarily hidden - Build a Task button
                <button
                  type="button"
                  onClick={openBuildTaskDialog}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-50 via-blue-50 to-cyan-50 dark:from-sky-900/40 dark:via-blue-900/40 dark:to-cyan-900/40 border border-sky-300/70 dark:border-sky-600/50 px-6 py-3 text-sm font-bold text-sky-700 dark:text-sky-300 shadow-[0_0_40px_rgba(56,189,248,0.25)] hover:from-sky-100 hover:via-blue-100 hover:to-cyan-100 dark:hover:from-sky-800/50 dark:hover:via-blue-800/50 dark:hover:to-cyan-800/50 hover:border-sky-300 hover:shadow-[0_0_70px_rgba(56,189,248,0.35)] hover:scale-110 transition-all duration-500"
                >
                  <Sparkles className="h-4 w-4 text-sky-600 dark:text-white group-hover:rotate-[360deg] transition-all duration-700" />
                  <span className="tracking-wide text-white ">Build a Task</span>
                </button>
                */}

                <button
                  type="button"
                  onClick={openBuildToolDialog}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-slate-700 via-slate-600 to-slate-700 px-6 py-3 text-sm font-bold text-white shadow-[0_0_40px_rgba(100,116,139,0.4)] hover:shadow-[0_0_80px_rgba(100,116,139,0.8)] hover:scale-110 transition-all duration-500"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-700" />
                  <span className="tracking-wide">Build a Tool</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Featured Agents Section */}
        <div className="mx-auto w-full max-w-6xl pb-6">
          <section className="px-6 sm:px-8 lg:px-12 pt-2">
            <h2 className="text-xl font-semibold text-white dark:text-white sm:text-2xl">
              <span className="bg-gradient-to-r from-blue-300 via-cyan-300 to-slate-300 bg-clip-text text-transparent">
                Your Agents
              </span>
            </h2>
          </section>

          <section className="flex-1 pb-3">
            <div className="relative">
              <div
                className="flex gap-6 overflow-x-auto overflow-y-visible px-6 sm:px-8 lg:px-12 pb-12 pt-8 scrollbar-hide"
                style={{
                  WebkitMaskImage:
                    'linear-gradient(to right, rgba(0,0,0,0) 0, rgba(0,0,0,1) 32px, rgba(0,0,0,1) calc(100% - 32px), rgba(0,0,0,0) 100%)',
                  maskImage:
                    'linear-gradient(to right, rgba(0,0,0,0) 0, rgba(0,0,0,1) 32px, rgba(0,0,0,1) calc(100% - 32px), rgba(0,0,0,0) 100%)',
                }}
              >
                {featuredAgents.length === 0 ? (
                  <div className="flex min-h-[200px] w-full items-center justify-center rounded-3xl border border-dashed border-blue-400/30 bg-slate-800/40 backdrop-blur-sm p-6 text-center text-sm text-blue-100/70">
                    <div className="space-y-2 max-w-md">
                      <p>Your workspace doesn&apos;t have any agents yet.</p>
                      <button
                        type="button"
                        onClick={onNavigateToAgents}
                        className="inline-flex items-center gap-2 rounded-md bg-blue-600/20 px-4 py-2 text-sm font-medium text-blue-100 shadow-sm transition hover:bg-blue-600/30"
                      >
                        Build your first agent
                        <span aria-hidden>→</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  featuredAgents.map(agent => (
                    <AgentCard
                      key={agent.id}
                      agent={agent}
                      onLaunchAgent={handleLaunchAgent}
                      onNavigateToAgent={handleNavigateToAgent}
                      onPhraseClick={handlePhraseClick}
                      examplePhraseTagFilter={
                        agent.id === AGLIT_ASSISTANT_ID ? ('hero' as const) : undefined
                      }
                      examplePhraseVariant={agent.id === AGLIT_ASSISTANT_ID ? 'hero' : 'default'}
                    />
                  ))
                )}
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Aglit Assistant Launcher */}
      <div className="pointer-events-none fixed bottom-5 right-4 z-[60] sm:bottom-8 sm:right-8">
        <button
          type="button"
          onClick={handleOpenAssistant}
          className="pointer-events-auto group flex items-center justify-center rounded-full animate-pulse-glow"
          aria-label={`Launch ${assistantName}`}
        >
          <span className="sr-only">Launch {assistantName}</span>
          <span className="relative flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br from-sky-400 via-sky-500 to-blue-600 p-[2px] opacity-95 transition duration-500 group-hover:opacity-100 shadow-[0_0_18px_rgba(30,64,175,0.35)]">
            <span className="flex h-full w-full items-center justify-center rounded-full bg-slate-950/95">
              <img
                src={getAssetPath('logo.png')}
                alt=""
                className="relative h-6 w-6 select-none rounded-full filter brightness-0 invert"
                draggable={false}
              />
            </span>
          </span>
        </button>
      </div>

      <ToolTypeSelectionDialog
        isOpen={showToolTypeDialog}
        onClose={() => setShowToolTypeDialog(false)}
        onSelectType={handleToolBuilderSelection}
      />

      {/* Session Dialog */}
      {showSessionDialog && Boolean(sessionAgentId) && (
        <SessionDialog
          key={sessionDialogKey}
          isOpen={showSessionDialog && Boolean(sessionAgentId)}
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
