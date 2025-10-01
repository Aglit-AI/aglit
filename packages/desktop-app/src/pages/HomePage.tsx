import { useEffect, useMemo, useState } from 'react';

import analyticsService from '@/analytics';
import { Dialog } from '@/components/universal/Dialog';
import { OneShotDialog } from '@/components/universal/OneShotDialog';
import api from '@/hooks/api';
import { useToast } from '@/hooks/useToast';
import { useAgentStore } from '@/stores/agentStore';
import { useAgentUiStore } from '@/stores/agentUiStore';
import { useChatStateStore } from '@/stores/chatStateStore';
import { ensureAskPrefix } from '@/utils/messagePrefix';
import { Sparkles } from 'lucide-react';

interface HomePageProps {
  onNavigateToAgents?: () => void;
}

// Carousel component for example phrases
function ExamplePhraseCarousel({
  phrases,
  agentId,
  agentName,
  onPhraseClick
}: {
  phrases?: string[];
  agentId: string;
  agentName: string;
  onPhraseClick: (agentId: string, phrase: string) => void;
}) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isVisible, setIsVisible] = useState(true);

  useEffect(() => {
    if (!phrases || phrases.length <= 1) return;

    const interval = setInterval(() => {
      // Fade out
      setIsVisible(false);

      // Change phrase after fade out
      setTimeout(() => {
        setCurrentIndex((prev) => (prev + 1) % phrases.length);
        // Fade in
        setIsVisible(true);
      }, 400);
    }, 5000); // Change phrase every 5 seconds

    return () => clearInterval(interval);
  }, [phrases]);

  if (!phrases || phrases.length === 0) return null;

  const prefixedPhrase = ensureAskPrefix(agentName, phrases[currentIndex] ?? '');

  return (
    <div className="overflow-hidden w-full">
      <p
        onClick={() => onPhraseClick(agentId, prefixedPhrase)}
        className={`text-xs italic text-blue-200/70 cursor-pointer hover:text-blue-200 hover:underline transition-all duration-400 line-clamp-2 w-full ${
          isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1'
        }`}
      >
        "{prefixedPhrase}"
      </p>
    </div>
  );
}

export function HomePage({ onNavigateToAgents }: HomePageProps) {
  const agents = useAgentStore(state => state.agents);
  const setCurrentAgent = useAgentStore(state => state.setCurrentAgent);
  const setPendingAction = useAgentUiStore(state => state.setPendingAction);
  const { createChat, setActiveChat } = useChatStateStore();
  const [currentTime, setCurrentTime] = useState(new Date());
  const [remoteConfigStatus, setRemoteConfigStatus] = useState<Record<string, boolean>>({});
  const [showBuildToolDialog, setShowBuildToolDialog] = useState(false);
  const [showBuildAgentDialog, setShowBuildAgentDialog] = useState(false);
  const [toolDescription, setToolDescription] = useState('');
  const [agentDescription, setAgentDescription] = useState('');
  const [showOneShotDialog, setShowOneShotDialog] = useState(false);
  const [oneShotAgentId, setOneShotAgentId] = useState('');
  const [oneShotProvider, setOneShotProvider] = useState<'claude' | 'codex'>('claude');
  const [oneShotInitialMessage, setOneShotInitialMessage] = useState('');

  // Toast notifications
  const { info } = useToast();

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  // Check remote configuration status for all agents using individual status endpoints
  useEffect(() => {
    const checkRemoteStatus = async () => {
      try {
        const statusMap: Record<string, boolean> = {};

        // Check each agent's remote access status individually
        await Promise.all(agents.map(async (agent) => {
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
        }));

        setRemoteConfigStatus(statusMap);
      } catch (error) {
        console.error('Failed to check remote status:', error);
      }
    };

    if (agents.length > 0) {
      checkRemoteStatus();
      // Check status every 30 seconds
      const interval = setInterval(checkRemoteStatus, 30000);
      return () => clearInterval(interval);
    }
  }, [agents]);

  const handleCreateNewChat = async (message: string) => {

    try {
      // Track chat creation event
      analyticsService.trackEvent('chat_created', {
        source: 'home_page',
        message_preview: message.substring(0, 50),
        timestamp: Date.now()
      });

      // Create a new chat WITH the initial message
      const chatId = await createChat(message); // Pass the message here

      // Navigate to chat view immediately after creating the chat
      setActiveChat(chatId, 'chat');

      // The createChat function now handles triggering the AI response
    } catch (error) {
      console.error('🚀 HomePage: Failed to create chat:', error);
      // TODO: Show error message to user
    }
  };

  const featuredAgents = useMemo(
    () =>
      agents.filter(agent => {
        if (!agent?.id) return false;
        // Exclude hidden agents and agent/tool builders (covered by hero CTAs)
        // Agent Builder UUID: af7b3c4d-2e15-4a8f-9b1c-8d4e5f6a7b8c
        // Tool Builder UUID: e1b7c8d9-6059-7ec2-df50-2b8c9d0e1f2a
        return !agent.id.startsWith('hidden-') &&
               agent.id !== 'af7b3c4d-2e15-4a8f-9b1c-8d4e5f6a7b8c' &&
               agent.id !== 'e1b7c8d9-6059-7ec2-df50-2b8c9d0e1f2a';
      }),
    [agents]
  );

  const handleAgentAction = (agentId: string, action: 'enableLocally' | 'enableRemotely') => {
    // Track agent interaction
    analyticsService.trackEvent('agent_action', {
      agent_id: agentId,
      action,
      source: 'home_page',
      timestamp: Date.now()
    });

    setCurrentAgent(agentId);
    setPendingAction(agentId, action);
    onNavigateToAgents?.();
  };

  const handleLaunchAgent = async (agentId: string) => {
    try {
      // Get agent name for toast
      const agent = agents.find(a => a.id === agentId);
      const agentName = agent?.name || agentId;

      // Show toast notification
      info(`Starting interactive agent with ${agentName}...`, 3000);

      // Track launch event
      analyticsService.trackEvent('agent_launched', {
        agent_id: agentId,
        source: 'home_page',
        timestamp: Date.now()
      });


      // Get user's LLM provider preference
      const settingsResponse = await api.call<{
        success: boolean;
        settings: { llmProvider?: 'anthropic' | 'openai' };
      }>({
        method: 'GET',
        path: '/system/user-settings',
      });

      if (!settingsResponse.success || !settingsResponse.settings.llmProvider) {
        throw new Error('LLM provider not configured. Please complete setup in Settings.');
      }

      const provider = settingsResponse.settings.llmProvider === 'anthropic' ? 'claude' : 'codex';

      // Get available terminal profiles
      const profilesResponse = await api.call<{ profiles: any[] }>({
        method: 'GET',
        path: '/terminals/profiles'
      });


      const profileId = profilesResponse.profiles?.[0]?.id;
      if (!profileId) {
        throw new Error('No terminal profiles available');
      }

      // Build the launch command
      const command = `aglit -p ${provider} -a ${agentId}`;


      // Launch terminal with aglit CLI command
      const result = await api.call({
        method: 'POST',
        path: '/terminals/profiles/:profileId/launch',
        params: { profileId },
        body: {
          executionMode: 'unrestricted',
          autoRunCommand: command,
          agentId
        }
      });

    } catch (error) {
      console.error('❌ [HomePage] Failed to launch agent:', error);
    }
  };

  const handlePhraseClick = async (agentId: string, phrase: string) => {
    try {
      // Get user's LLM provider preference
      const settingsResponse = await api.call<{
        success: boolean;
        settings: { llmProvider?: 'anthropic' | 'openai' };
      }>({
        method: 'GET',
        path: '/system/user-settings',
      });

      const provider = settingsResponse.success && settingsResponse.settings.llmProvider === 'anthropic' ? 'claude' : 'codex';

      setOneShotAgentId(agentId);
      setOneShotProvider(provider);
      setOneShotInitialMessage(phrase);
      setShowOneShotDialog(true);
    } catch (error) {
      console.error('Failed to handle phrase click:', error);
      // Fallback to claude
      setOneShotAgentId(agentId);
      setOneShotProvider('claude');
      setOneShotInitialMessage(phrase);
      setShowOneShotDialog(true);
    }
  };

  const handleBuildAgent = async () => {
    if (!agentDescription.trim()) return;

    try {
      // Track build agent event
      analyticsService.trackEvent('build_agent_started', {
        source: 'home_page',
        timestamp: Date.now()
      });


      // Get user's LLM provider preference
      const settingsResponse = await api.call<{
        success: boolean;
        settings: { llmProvider?: 'anthropic' | 'openai' };
      }>({
        method: 'GET',
        path: '/system/user-settings',
      });

      if (!settingsResponse.success || !settingsResponse.settings.llmProvider) {
        throw new Error('LLM provider not configured. Please complete setup in Settings.');
      }

      const provider = settingsResponse.settings.llmProvider === 'anthropic' ? 'claude' : 'codex';

      // Get available terminal profiles
      const profilesResponse = await api.call<{ profiles: any[] }>({
        method: 'GET',
        path: '/terminals/profiles'
      });


      const profileId = profilesResponse.profiles?.[0]?.id;
      if (!profileId) {
        throw new Error('No terminal profiles available');
      }

      const agentBuilderId = 'af7b3c4d-2e15-4a8f-9b1c-8d4e5f6a7b8c'; // Agent Builder UUID
      const agentBuilderName = agents.find(agent => agent.id === agentBuilderId)?.name || 'Agent Builder';
      const query = `I want to build an agent. Here's what it should do:\n\n${agentDescription}`;
      const prefixedQuery = ensureAskPrefix(agentBuilderName, query);
      const escapedQuery = prefixedQuery.replace(/'/g, "'\\''");
      const command = `aglit -p ${provider} -a ${agentBuilderId} -i '${escapedQuery}'`;


      // Launch terminal with aglit CLI command for agent-builder
      const result = await api.call({
        method: 'POST',
        path: '/terminals/profiles/:profileId/launch',
        params: { profileId },
        body: {
          executionMode: 'unrestricted',
          autoRunCommand: command,
          agentId: agentBuilderId
        }
      });


      setShowBuildAgentDialog(false);
      setAgentDescription('');
    } catch (error) {
      console.error('❌ [HomePage] Failed to build agent:', error);
    }
  };

  const handleBuildTool = async () => {
    if (!toolDescription.trim()) return;

    try {
      // Track build tool event
      analyticsService.trackEvent('build_tool_started', {
        source: 'home_page',
        timestamp: Date.now()
      });


      // Get user's LLM provider preference
      const settingsResponse = await api.call<{
        success: boolean;
        settings: { llmProvider?: 'anthropic' | 'openai' };
      }>({
        method: 'GET',
        path: '/system/user-settings',
      });

      if (!settingsResponse.success || !settingsResponse.settings.llmProvider) {
        throw new Error('LLM provider not configured. Please complete setup in Settings.');
      }

      const provider = settingsResponse.settings.llmProvider === 'anthropic' ? 'claude' : 'codex';

      // Get available terminal profiles
      const profilesResponse = await api.call<{ profiles: any[] }>({
        method: 'GET',
        path: '/terminals/profiles'
      });


      const profileId = profilesResponse.profiles?.[0]?.id;
      if (!profileId) {
        throw new Error('No terminal profiles available');
      }

      const toolBuilderId = 'e1b7c8d9-6059-7ec2-df50-2b8c9d0e1f2a'; // Tool Builder UUID
      const toolBuilderName = agents.find(agent => agent.id === toolBuilderId)?.name || 'Tool Builder';
      const query = `I want to build a tool. Here's what it should do:\n\n${toolDescription}`;
      const prefixedQuery = ensureAskPrefix(toolBuilderName, query);
      const escapedQuery = prefixedQuery.replace(/'/g, "'\\''");
      const command = `aglit -p ${provider} -a ${toolBuilderId} -i '${escapedQuery}'`;


      // Launch terminal with aglit CLI command for tool-builder
      const result = await api.call({
        method: 'POST',
        path: '/terminals/profiles/:profileId/launch',
        params: { profileId },
        body: {
          executionMode: 'unrestricted',
          autoRunCommand: command,
          agentId: toolBuilderId
        }
      });


      setShowBuildToolDialog(false);
      setToolDescription('');
    } catch (error) {
      console.error('❌ [HomePage] Failed to build tool:', error);
    }
  };


  const heroStats = [
    { label: '# Agents', value: '5', hint: 'from launch to first prompt' },
    { label: '# Convos', value: '128', hint: 'ready-to-run templates' },
    { label: 'Live agent fleet', value: '18', hint: 'curated for this workspace' },
  ];

  return (
    <div className="relative flex h-full flex-col overflow-y-auto bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 dark:from-slate-950 dark:via-slate-900 dark:to-neutral-950 justify-center">
      {/* Epic animated mesh background - Fixed position for smooth scrolling */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none" style={{ willChange: 'transform' }}>
        {/* Large animated orbs */}
        <div className="absolute top-0 left-1/4 w-[800px] h-[800px] bg-blue-500/30 dark:bg-blue-500/30 rounded-full blur-[150px] animate-pulse" style={{ transform: 'translateZ(0)' }}></div>
        <div className="absolute bottom-0 right-1/4 w-[700px] h-[700px] bg-slate-700/30 dark:bg-slate-700/30 rounded-full blur-[150px] animate-pulse" style={{ animationDelay: '1s', transform: 'translateZ(0)' }}></div>
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[900px] h-[900px] bg-sky-500/20 dark:bg-sky-500/20 rounded-full blur-[180px] animate-pulse" style={{ animationDelay: '2s', transform: 'translateZ(0)' }}></div>

        {/* Additional accent orbs */}
        <div className="absolute top-1/4 right-1/3 w-[400px] h-[400px] bg-cyan-500/20 dark:bg-cyan-500/20 rounded-full blur-[120px] animate-pulse" style={{ animationDelay: '1.5s', transform: 'translateZ(0)' }}></div>
        <div className="absolute bottom-1/4 left-1/3 w-[500px] h-[500px] bg-blue-600/20 dark:bg-blue-600/20 rounded-full blur-[140px] animate-pulse" style={{ animationDelay: '2.5s', transform: 'translateZ(0)' }}></div>
      </div>

      {/* Animated grid overlay - Fixed position */}
      <div className="fixed inset-0 bg-[linear-gradient(rgba(56,189,248,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.03)_1px,transparent_1px)] bg-[size:100px_100px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,#000_70%,transparent_110%)] animate-pulse pointer-events-none" style={{ animationDuration: '4s', transform: 'translateZ(0)' }}></div>

      {/* Floating particles - Reduced count for performance */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none" style={{ transform: 'translateZ(0)' }}>
        {[...Array(20)].map((_, i) => (
          <div
            key={i}
            className="absolute rounded-full"
            style={{
              width: `${2 + Math.random() * 4}px`,
              height: `${2 + Math.random() * 4}px`,
              background: i % 3 === 0 ? 'rgba(56, 189, 248, 0.4)' : i % 3 === 1 ? 'rgba(37, 99, 235, 0.4)' : 'rgba(147, 197, 253, 0.3)',
              left: `${Math.random() * 100}%`,
              top: `${Math.random() * 100}%`,
              animation: `float ${5 + Math.random() * 10}s ease-in-out infinite`,
              animationDelay: `${Math.random() * 5}s`,
              boxShadow: '0 0 10px currentColor',
              transform: 'translateZ(0)'
            }}
          />
        ))}
      </div>

      {/* Content Container - Centered */}
      <div className="relative z-10 flex flex-col items-center justify-center flex-1 w-full">
        {/* Hero Section */}
        <div className="mx-auto flex flex-col items-center justify-center gap-4 p-4 sm:px-8 lg:px-12 py-8">
          <div className="text-center space-y-4 w-full max-w-5xl">
            {/* Epic Badge */}
            <div className="inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-blue-500/20 via-slate-800/20 to-blue-500/20 border border-blue-400/40 px-4 py-2 backdrop-blur-2xl shadow-[0_0_40px_rgba(56,189,248,0.3)] hover:shadow-[0_0_80px_rgba(56,189,248,0.6)] transition-all duration-500 group opacity-0 animate-fade-in-up animate-float hover:scale-110">
              <img src="/logo.png" alt="Aglit AI" className="h-4 w-4 brightness-0 invert group-hover:scale-125 group-hover:rotate-[360deg] transition-all duration-700" />
              <span className="text-xs font-bold uppercase tracking-[0.4em] bg-gradient-to-r from-blue-200 via-cyan-200 to-slate-300 bg-clip-text text-transparent animate-gradient bg-[length:200%_auto]">
                Aglit AI
              </span>
            </div>

            {/* Compact Headline */}
            <div className="space-y-2">
              <h1
                className="mx-auto flex w-full max-w-5xl flex-nowrap items-baseline justify-center whitespace-nowrap text-center font-black leading-[1.05] tracking-tight sm:tracking-tighter"
                style={{ fontSize: 'clamp(0.6rem, 4vw, 4.5rem)' }}
              >
                <span className="inline-flex pr-[0.05em] text-transparent bg-clip-text bg-gradient-to-r from-white via-blue-100 to-white opacity-0 animate-fade-in-up drop-shadow-[0_0_30px_rgba(255,255,255,0.5)]" style={{ animationDelay: '0.1s' }}>
                  Build agents in
                </span>
                <span className="relative inline-flex mx-[0.04em] opacity-0 animate-fade-in-up" style={{ animationDelay: '0.3s' }}>
                  {/* Triple layer glow effect */}
                  <span className="pointer-events-none absolute inset-0 blur-[28px] bg-gradient-to-r from-blue-600 via-cyan-400 to-sky-400 opacity-70 animate-pulse"></span>
                  <span className="pointer-events-none absolute inset-0 blur-[18px] bg-gradient-to-r from-blue-500 via-cyan-300 to-sky-500 opacity-60"></span>
                  <span className="pointer-events-none absolute inset-0 blur-[10px] bg-gradient-to-r from-blue-400 to-sky-400 opacity-50 animate-pulse" style={{ animationDelay: '0.5s' }}></span>
                  {/* Main text with animated gradient */}
                  <span className="relative text-transparent bg-clip-text bg-gradient-to-r from-blue-400 via-cyan-300 to-sky-400 animate-gradient bg-[length:200%_auto] drop-shadow-[0_0_24px_rgba(56,189,248,0.7)] hover:scale-105 transition-transform duration-300">minutes</span>
                </span>
                <span className="inline-flex pl-[0.05em] text-transparent bg-clip-text bg-gradient-to-r from-white via-slate-100 to-white opacity-0 animate-fade-in-up drop-shadow-[0_0_30px_rgba(255,255,255,0.5)]" style={{ animationDelay: '0.5s' }}>
                  not months
                </span>
              </h1>

              <p
                className="mx-auto w-full max-w-5xl whitespace-nowrap text-center text-blue-100/90 leading-relaxed font-light pt-1 opacity-0 animate-fade-in-up"
                style={{ animationDelay: '0.7s', fontSize: 'clamp(0.65rem, 1.8vw, 1.125rem)' }}
              >
                <span className="inline-block bg-gradient-to-r from-cyan-300 to-blue-300 bg-clip-text text-transparent font-bold pb-1">One click.</span> <span className="inline-block bg-gradient-to-r from-cyan-300 to-blue-300 bg-clip-text text-transparent font-bold pb-1">Production-ready AI agents.</span>
              </p>

              {/* CTA Buttons */}
              <div className="flex flex-wrap items-center justify-center gap-3 pt-3 opacity-0 animate-fade-in-up" style={{ animationDelay: '0.9s' }}>
                <button
                  type="button"
                  onClick={() => setShowBuildAgentDialog(true)}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 text-sm font-bold text-white shadow-[0_0_60px_rgba(59,130,246,0.6)] hover:shadow-[0_0_100px_rgba(59,130,246,1)] hover:scale-110 transition-all duration-500"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-700" />
                  <span className="tracking-wide">Build an Agent</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowBuildToolDialog(true)}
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
        <div className="mx-auto w-full max-w-6xl px-6 sm:px-10 lg:px-16 pb-6">
        <section className="px-6 pt-2">
          <h2 className="text-xl font-semibold text-white dark:text-white sm:text-2xl">
            <span className="bg-gradient-to-r from-blue-300 via-cyan-300 to-slate-300 bg-clip-text text-transparent">Your Agents</span>
          </h2>
        </section>

        <section className="px-6 flex-1 pb-3">
          <div className="relative -mx-6 sm:-mx-10 lg:-mx-16">
            <div className="flex gap-6 overflow-x-auto overflow-y-visible px-6 pb-12 pt-8 sm:px-10 lg:px-16 scrollbar-hide" style={{ willChange: 'scroll-position', transform: 'translateZ(0)' }}>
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
                featuredAgents.map(agent => {
                  const initials = agent.name
                    .split(' ')
                    .map(part => part.charAt(0))
                    .join('')
                    .slice(0, 2)
                    .toUpperCase();
                  const trimmedDescription = agent.shortDescription?.trim();
                  const displayDescription = trimmedDescription
                    ? `${trimmedDescription.slice(0, 160)}${
                        trimmedDescription.length > 160 ? '…' : ''
                      }`
                    : 'No description provided yet.';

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
                              className="w-11 h-11 rounded-lg object-cover shadow-sm flex-shrink-0"
                            />
                          ) : (
                            <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg bg-cyan-500/20 text-base font-semibold text-cyan-300 border border-cyan-400/30">
                              {initials}
                            </div>
                          )}
                          <div className="flex flex-1 flex-col gap-0.5 min-w-0">
                            <h3 className="text-lg font-semibold text-white leading-tight">
                              {agent.name}
                            </h3>
                            {/* Example phrase carousel */}
                            <ExamplePhraseCarousel
                              phrases={agent.examplePhrases}
                              agentId={agent.id}
                              agentName={agent.name}
                              onPhraseClick={handlePhraseClick}
                            />
                          </div>
                        </div>

                        <p className="text-sm leading-relaxed text-blue-100/80 line-clamp-3 mt-1">
                          {displayDescription}
                        </p>

                        {/* Launch buttons footer */}
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleLaunchAgent(agent.id)}
                            className="flex-1 group inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-3 py-2.5 text-sm font-bold text-white shadow-[0_0_20px_rgba(59,130,246,0.3)] hover:shadow-[0_0_40px_rgba(59,130,246,0.6)] hover:scale-105 transition-all duration-300"
                          >
                            <Sparkles size={14} />
                            <span>Interactive</span>
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              // Get user's LLM provider preference
                              try {
                                const settingsResponse = await api.call<{
                                  success: boolean;
                                  settings: { llmProvider?: 'anthropic' | 'openai' };
                                }>({
                                  method: 'GET',
                                  path: '/system/user-settings',
                                });

                                const provider = settingsResponse.success && settingsResponse.settings.llmProvider === 'anthropic' ? 'claude' : 'codex';
                                setOneShotProvider(provider);
                              } catch (error) {
                                console.error('Failed to get provider preference:', error);
                                setOneShotProvider('claude'); // fallback
                              }

                              setOneShotAgentId(agent.id);
                              setShowOneShotDialog(true);
                            }}
                            className="flex-1 group inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-slate-700 via-slate-600 to-slate-700 px-3 py-2.5 text-sm font-bold text-white shadow-[0_0_15px_rgba(100,116,139,0.2)] hover:shadow-[0_0_30px_rgba(100,116,139,0.5)] hover:scale-105 transition-all duration-300"
                          >
                            <Sparkles size={14} />
                            <span>One-shot</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </div>
        </section>
        </div>
      </div>

      {/* Build Agent Dialog */}
      <Dialog
        isOpen={showBuildAgentDialog}
        onClose={() => setShowBuildAgentDialog(false)}
        title="Build a Custom Agent"
        maxWidth="3xl"
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-blue-200 mb-2">
              Describe what your agent should do
            </label>
            <textarea
              value={agentDescription}
              onChange={(e) => setAgentDescription(e.target.value)}
              className="w-full h-40 px-4 py-3 bg-slate-800/50 border border-blue-400/30 rounded-lg text-blue-100 placeholder-blue-300/40 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
              placeholder="Example: I want an agent that can monitor my GitHub repositories and automatically create pull requests to fix common code quality issues like unused imports, missing type hints, and formatting problems."
            />
          </div>

          <div className="bg-blue-500/10 border border-blue-400/20 rounded-lg p-4">
            <p className="text-sm text-blue-100/80 leading-relaxed">
              <span className="font-semibold text-blue-200">💡 Tip:</span> Be specific about:
            </p>
            <ul className="mt-2 space-y-1 text-sm text-blue-100/70 list-disc list-inside ml-2">
              <li>What tasks the agent should automate</li>
              <li>What services or APIs it needs to integrate with</li>
              <li>How it should make decisions or respond to events</li>
            </ul>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-3 pt-4 border-t border-blue-400/20">
          <button
            type="button"
            onClick={() => setShowBuildAgentDialog(false)}
            className="px-6 py-3 rounded-lg text-slate-300 hover:bg-slate-800/50 transition-colors duration-300"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleBuildAgent}
            disabled={!agentDescription.trim()}
            className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
            <span>Build Agent</span>
          </button>
        </div>
      </Dialog>

      {/* Build Tool Dialog */}
      <Dialog
        isOpen={showBuildToolDialog}
        onClose={() => setShowBuildToolDialog(false)}
        title="Build a Custom Tool"
        maxWidth="3xl"
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-blue-200 mb-2">
              Describe what you want to build
            </label>
            <textarea
              value={toolDescription}
              onChange={(e) => setToolDescription(e.target.value)}
              className="w-full h-40 px-4 py-3 bg-slate-800/50 border border-blue-400/30 rounded-lg text-blue-100 placeholder-blue-300/40 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
              placeholder="Example: I frequently run into issues where my internal crypto ledger doesn't match what's on the public block chain. I want a tool that can easily look at the public ledger to view transactions for a wallet and find it's current value for Ethereum."
            />
          </div>

          <div className="bg-blue-500/10 border border-blue-400/20 rounded-lg p-4">
            <p className="text-sm text-blue-100/80 leading-relaxed">
              <span className="font-semibold text-blue-200">💡 Tip:</span> Be specific about:
            </p>
            <ul className="mt-2 space-y-1 text-sm text-blue-100/70 list-disc list-inside ml-2">
              <li>What problem you're trying to solve</li>
              <li>What data sources or APIs you want to use</li>
              <li>What the tool should output or accomplish</li>
            </ul>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-3 pt-4 border-t border-blue-400/20">
          <button
            type="button"
            onClick={() => setShowBuildToolDialog(false)}
            className="px-6 py-3 rounded-lg text-slate-300 hover:bg-slate-800/50 transition-colors duration-300"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleBuildTool}
            disabled={!toolDescription.trim()}
            className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
            <span>Build Tool</span>
          </button>
        </div>
      </Dialog>

      {/* One-shot Dialog */}
      <OneShotDialog
        isOpen={showOneShotDialog}
        onClose={() => setShowOneShotDialog(false)}
        agentId={oneShotAgentId}
        provider={oneShotProvider}
        initialMessage={oneShotInitialMessage}
      />
    </div>
  );
}
