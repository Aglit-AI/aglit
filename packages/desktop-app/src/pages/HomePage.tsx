import { useAgentStore } from '@/stores/agentStore';
import { useAgentUiStore } from '@/stores/agentUiStore';
import { useChatStateStore } from '@/stores/chatStateStore';
import { Sparkles, X } from 'lucide-react';

import { useEffect, useMemo, useState } from 'react';

import analyticsService from '@/analytics';
import api from '@/hooks/api';

interface HomePageProps {
  onNavigateToAgents?: () => void;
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
  const [oneShotQuery, setOneShotQuery] = useState('');
  const [oneShotResponse, setOneShotResponse] = useState('');
  const [oneShotLoading, setOneShotLoading] = useState(false);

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
    console.log('🚀 HomePage: Starting handleCreateNewChat with message:', message);

    try {
      // Track chat creation event
      analyticsService.trackEvent('chat_created', {
        source: 'home_page',
        message_preview: message.substring(0, 50),
        timestamp: Date.now()
      });

      // Create a new chat WITH the initial message
      console.log('🚀 HomePage: Creating new chat...');
      const chatId = await createChat(message); // Pass the message here
      console.log('🚀 HomePage: Chat created with ID:', chatId);

      // Navigate to chat view immediately after creating the chat
      console.log('🚀 HomePage: Navigating to chat view...');
      setActiveChat(chatId, 'chat');
      console.log('🚀 HomePage: Navigation to chat view completed');

      // The createChat function now handles triggering the AI response
      console.log('🚀 HomePage: Chat creation completed successfully');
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
        return !agent.id.startsWith('hidden-') &&
               agent.id !== 'agent-builder' &&
               agent.id !== 'tool-builder';
      }),
    [agents]
  );

  const fallbackTags: Record<string, string[]> = {
    'agent-builder': ['native'],
    'web-development-agent-claude': ['eng', 'claude'],
    'web-development-agent-codex': ['eng', 'codex'],
    'executive-assistant-default': ['ops', 'google'],
    'browser-explorer': ['browser'],
  };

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
      // Track launch event
      analyticsService.trackEvent('agent_launched', {
        agent_id: agentId,
        source: 'home_page',
        timestamp: Date.now()
      });

      console.log('🚀 [HomePage] Launching agent:', agentId);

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
      console.log(`✅ [HomePage] Using provider: ${provider} (from ${settingsResponse.settings.llmProvider})`);

      // Get available terminal profiles
      const profilesResponse = await api.call<{ profiles: any[] }>({
        method: 'GET',
        path: '/terminals/profiles'
      });

      console.log('📋 [HomePage] Terminal profiles:', profilesResponse);

      const profileId = profilesResponse.profiles?.[0]?.id;
      if (!profileId) {
        throw new Error('No terminal profiles available');
      }

      // Build the launch command
      const command = `aglit -p ${provider} -a ${agentId}`;

      console.log('🔧 [HomePage] Launching terminal with command:', command);

      // Launch terminal with aglit CLI command
      const result = await api.call({
        method: 'POST',
        path: '/terminals/profiles/:profileId/launch',
        params: { profileId },
        body: {
          executionMode: 'unrestricted',
          autoRunCommand: command
        }
      });

      console.log('✅ [HomePage] Agent launched successfully:', result);
    } catch (error) {
      console.error('❌ [HomePage] Failed to launch agent:', error);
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

      console.log('🚀 [HomePage] Starting build agent flow...');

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
      console.log(`✅ [HomePage] Using provider: ${provider} (from ${settingsResponse.settings.llmProvider})`);

      // Get available terminal profiles
      const profilesResponse = await api.call<{ profiles: any[] }>({
        method: 'GET',
        path: '/terminals/profiles'
      });

      console.log('📋 [HomePage] Terminal profiles:', profilesResponse);

      const profileId = profilesResponse.profiles?.[0]?.id;
      if (!profileId) {
        throw new Error('No terminal profiles available');
      }

      // Build the command with the user's description and selected provider
      const query = `I want to build an agent. Here's what it should do:\n\n${agentDescription}`;
      // Escape the query for shell: replace double quotes and escape single quotes
      const escapedQuery = query.replace(/'/g, "'\\''");
      const command = `aglit -p ${provider} -a agent-builder -i '${escapedQuery}'`;

      console.log('🔧 [HomePage] Launching terminal with command:', command);

      // Launch terminal with aglit CLI command for agent-builder
      const result = await api.call({
        method: 'POST',
        path: '/terminals/profiles/:profileId/launch',
        params: { profileId },
        body: {
          executionMode: 'unrestricted',
          autoRunCommand: command
        }
      });

      console.log('✅ [HomePage] Terminal launched successfully:', result);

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

      console.log('🚀 [HomePage] Starting build tool flow...');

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
      console.log(`✅ [HomePage] Using provider: ${provider} (from ${settingsResponse.settings.llmProvider})`);

      // Get available terminal profiles
      const profilesResponse = await api.call<{ profiles: any[] }>({
        method: 'GET',
        path: '/terminals/profiles'
      });

      console.log('📋 [HomePage] Terminal profiles:', profilesResponse);

      const profileId = profilesResponse.profiles?.[0]?.id;
      if (!profileId) {
        throw new Error('No terminal profiles available');
      }

      // Build the command with the user's description and selected provider
      const query = `I want to build a tool. Here's what it should do:\n\n${toolDescription}`;
      const escapedQuery = query.replace(/'/g, "'\\''");
      const command = `aglit -p ${provider} -a tool-builder -i '${escapedQuery}'`;

      console.log('🔧 [HomePage] Launching terminal with command:', command);

      // Launch terminal with aglit CLI command for tool-builder
      const result = await api.call({
        method: 'POST',
        path: '/terminals/profiles/:profileId/launch',
        params: { profileId },
        body: {
          executionMode: 'unrestricted',
          autoRunCommand: command
        }
      });

      console.log('✅ [HomePage] Terminal launched successfully:', result);

      setShowBuildToolDialog(false);
      setToolDescription('');
    } catch (error) {
      console.error('❌ [HomePage] Failed to build tool:', error);
    }
  };

  const handleLaunchOneShot = async () => {
    if (!oneShotQuery.trim()) return;

    try {
      setOneShotLoading(true);
      setOneShotResponse('');

      // Track one-shot launch event
      analyticsService.trackEvent('agent_one_shot_launched', {
        agent_id: oneShotAgentId,
        source: 'home_page',
        timestamp: Date.now()
      });

      console.log('🚀 [HomePage] Starting one-shot execution for agent:', oneShotAgentId);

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
      console.log(`✅ [HomePage] Using provider: ${provider} (from ${settingsResponse.settings.llmProvider})`);

      // Execute one-shot command
      const result = await api.call<{ output: string; success: boolean; error?: string }>({
        method: 'POST',
        path: '/agents/:agentId/execute-one-shot',
        params: { agentId: oneShotAgentId },
        body: {
          provider,
          query: oneShotQuery
        }
      });

      if (result.success) {
        setOneShotResponse(result.output);
      } else {
        setOneShotResponse(`Error: ${result.error || 'Unknown error occurred'}`);
      }

      console.log('✅ [HomePage] One-shot execution completed');
    } catch (error) {
      console.error('❌ [HomePage] Failed to execute one-shot:', error);
      setOneShotResponse(`Error: ${error instanceof Error ? error.message : 'Unknown error occurred'}`);
    } finally {
      setOneShotLoading(false);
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
          <div className="text-center space-y-4 max-w-5xl">
            {/* Epic Badge */}
            <div className="inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-blue-500/20 via-slate-800/20 to-blue-500/20 border border-blue-400/40 px-4 py-2 backdrop-blur-2xl shadow-[0_0_40px_rgba(56,189,248,0.3)] hover:shadow-[0_0_80px_rgba(56,189,248,0.6)] transition-all duration-500 group opacity-0 animate-fade-in-up animate-float hover:scale-110">
              <img src="/logo.png" alt="Aglit AI" className="h-4 w-4 brightness-0 invert group-hover:scale-125 group-hover:rotate-[360deg] transition-all duration-700" />
              <span className="text-xs font-bold uppercase tracking-[0.4em] bg-gradient-to-r from-blue-200 via-cyan-200 to-slate-300 bg-clip-text text-transparent animate-gradient bg-[length:200%_auto]">
                Aglit AI
              </span>
            </div>

            {/* Compact Headline */}
            <div className="space-y-2">
              <h1 className="flex text-3xl sm:text-4xl md:text-5xl lg:text-6xl font-black leading-[1.1] tracking-tighter">
                <span className="block text-transparent bg-clip-text bg-gradient-to-r from-white via-blue-100 to-white opacity-0 animate-fade-in-up drop-shadow-[0_0_30px_rgba(255,255,255,0.5)] pb-1" style={{ animationDelay: '0.1s' }}>
                  Build agents in
                </span>
                <span className="block relative opacity-0 animate-fade-in-up px-4" style={{ animationDelay: '0.3s' }}>
                  {/* Triple layer glow effect */}
                  <span className="absolute inset-0 blur-[80px] bg-gradient-to-r from-blue-600 via-cyan-400 to-sky-400 opacity-90 scale-110 animate-pulse"></span>
                  <span className="absolute inset-0 blur-[50px] bg-gradient-to-r from-blue-500 via-cyan-300 to-sky-500 opacity-80"></span>
                  <span className="absolute inset-0 blur-[25px] bg-gradient-to-r from-blue-400 to-sky-400 opacity-70 animate-pulse" style={{ animationDelay: '0.5s' }}></span>
                  {/* Main text with animated gradient */}
                  <span className="relative text-transparent bg-clip-text bg-gradient-to-r from-blue-400 via-cyan-300 to-sky-400 animate-gradient bg-[length:200%_auto] drop-shadow-[0_0_60px_rgba(56,189,248,1)] hover:scale-105 transition-transform duration-300">minutes</span>
                </span>
                <span className="block text-transparent bg-clip-text bg-gradient-to-r from-white via-slate-100 to-white opacity-0 animate-fade-in-up drop-shadow-[0_0_30px_rgba(255,255,255,0.5)] pb-1" style={{ animationDelay: '0.5s' }}>
                  not months
                </span>
              </h1>

              <p className="text-sm md:text-base text-blue-100/90 max-w-3xl mx-auto leading-relaxed font-light pt-1 opacity-0 animate-fade-in-up" style={{ animationDelay: '0.7s' }}>
                <span className="inline-block bg-gradient-to-r from-cyan-300 to-blue-300 bg-clip-text text-transparent font-bold pb-1">One click.</span> <span className="inline-block bg-gradient-to-r from-cyan-300 to-blue-300 bg-clip-text text-transparent font-bold pb-1">Production-ready AI agents.</span>
              </p>

              {/* CTA Buttons */}
              <div className="flex flex-wrap items-center justify-center gap-3 pt-3 opacity-0 animate-fade-in-up" style={{ animationDelay: '0.9s' }}>
                <button
                  type="button"
                  onClick={() => setShowBuildAgentDialog(true)}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 text-sm font-bold text-white shadow-[0_0_60px_rgba(59,130,246,0.6)] hover:shadow-[0_0_100px_rgba(59,130,246,1)] hover:scale-110 transition-all duration-500 border-2 border-cyan-400/60 hover:border-cyan-300"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-700" />
                  <span className="tracking-wide">Build Agent</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowBuildToolDialog(true)}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-slate-700 via-slate-600 to-slate-700 px-6 py-3 text-sm font-bold text-white shadow-[0_0_40px_rgba(100,116,139,0.4)] hover:shadow-[0_0_80px_rgba(100,116,139,0.8)] hover:scale-110 transition-all duration-500 border-2 border-slate-400/40 hover:border-slate-300"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-700" />
                  <span className="tracking-wide">Build Tool</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Featured Agents Section */}
        <div className="mx-auto w-full max-w-6xl px-6 sm:px-10 lg:px-16 pb-6">
        <section className="px-6 pt-2 pb-3">
          <h2 className="text-xl font-semibold text-white dark:text-white sm:text-2xl">
            <span className="bg-gradient-to-r from-blue-300 via-cyan-300 to-slate-300 bg-clip-text text-transparent">Featured Agents</span>
          </h2>
        </section>

        <section className="flex-1 pb-3">
          <div className="relative -mx-6 sm:-mx-10 lg:-mx-16">
            <div className="flex gap-6 overflow-x-auto overflow-y-visible px-6 pb-12 pt-8 sm:px-10 lg:px-16" style={{ willChange: 'scroll-position', transform: 'translateZ(0)' }}>
              {featuredAgents.length === 0 ? (
                <div className="flex min-h-[200px] w-full items-center justify-center rounded-3xl border border-dashed border-blue-400/30 bg-slate-800/40 backdrop-blur-sm p-6 text-center text-sm text-blue-100/70">
                  <div className="space-y-2 max-w-md">
                    <p>Your workspace doesn&apos;t have any agents yet.</p>
                    <button
                      type="button"
                      onClick={onNavigateToAgents}
                      className="inline-flex items-center gap-2 rounded-md border border-blue-400/40 bg-blue-600/20 px-4 py-2 text-sm font-medium text-blue-100 shadow-sm transition hover:border-blue-400/60 hover:bg-blue-600/30"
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
                  const tags =
                    (agent.categories && agent.categories.length > 0
                      ? agent.categories
                      : fallbackTags[agent.id]) || [];
                  const displayDescription = trimmedDescription
                    ? `${trimmedDescription.slice(0, 160)}${
                        trimmedDescription.length > 160 ? '…' : ''
                      }`
                    : 'No description provided yet.';

                  return (
                    <article
                      key={agent.id}
                      className="group relative flex min-w-[300px] sm:min-w-[320px] max-w-[360px] flex-1 basis-[300px] snap-start rounded-2xl p-[1px] transition duration-300 hover:-translate-y-1 h-[200px]"
                    >
                      <span
                        className="absolute inset-0 rounded-3xl bg-gradient-to-br from-blue-500/30 via-slate-700/30 to-cyan-500/30"
                        aria-hidden
                      />
                      {/* Radial glow effect around entire card */}
                      <div className="relative flex h-full w-full flex-col justify-between rounded-[1.45rem] border border-blue-400/20 bg-slate-800/80 backdrop-blur-xl p-3 shadow-sm">
                        <div className="flex items-center gap-2">
                          {agent.picture ? (
                            <img
                              src={agent.picture}
                              alt={agent.name}
                              className="w-5 h-5 rounded object-cover bg-transparent"
                              style={{ backgroundColor: 'transparent' }}
                            />
                          ) : (
                            <div className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-gradient-to-br from-cyan-400 to-blue-500 text-[10px] font-bold text-white">
                              {initials}
                            </div>
                          )}
                          <div className="flex flex-1 flex-col">
                            <h3 className="text-base font-semibold text-white">
                              {agent.name}
                            </h3>
                            {tags.length > 0 && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                {tags.map(tag => (
                                  <span
                                    key={`${agent.id}-${tag}`}
                                    className="rounded-full border border-blue-400/30 bg-blue-600/20 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-blue-200"
                                  >
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>

                        <p className="text-sm leading-relaxed text-blue-100/80 line-clamp-3 mt-2">
                          {displayDescription}
                        </p>

                        {/* Launch buttons footer */}
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleLaunchAgent(agent.id)}
                            className="flex-1 group inline-flex items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-3 py-2 text-xs font-bold text-white shadow-[0_0_20px_rgba(59,130,246,0.3)] hover:shadow-[0_0_40px_rgba(59,130,246,0.6)] hover:scale-105 transition-all duration-300 border border-cyan-400/40"
                          >
                            <Sparkles size={12} />
                            <span>Interactive</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setOneShotAgentId(agent.id);
                              setOneShotQuery('');
                              setOneShotResponse('');
                              setShowOneShotDialog(true);
                            }}
                            className="flex-1 group inline-flex items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-slate-700 via-slate-600 to-slate-700 px-3 py-2 text-xs font-bold text-white shadow-[0_0_15px_rgba(100,116,139,0.2)] hover:shadow-[0_0_30px_rgba(100,116,139,0.5)] hover:scale-105 transition-all duration-300 border border-slate-400/40"
                          >
                            <Sparkles size={12} />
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
      {showBuildAgentDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up" onClick={() => setShowBuildAgentDialog(false)}>
          <div className="relative w-full max-w-3xl bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden" onClick={(e) => e.stopPropagation()}>
            {/* Header */}
            <div className="flex items-center justify-between px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20">
              <div className="flex items-center gap-3">
                <Sparkles className="h-6 w-6 text-cyan-300" />
                <h2 className="text-2xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">Build a Custom Agent</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowBuildAgentDialog(false)}
                className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300"
              >
                <X className="h-6 w-6 text-blue-300" />
              </button>
            </div>

            {/* Content */}
            <div className="px-8 py-6 space-y-6">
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
                  className="px-6 py-3 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors duration-300"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleBuildAgent}
                  disabled={!agentDescription.trim()}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
                  <span>Build Agent</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Build Tool Dialog */}
      {showBuildToolDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up" onClick={() => setShowBuildToolDialog(false)}>
          <div className="relative w-full max-w-3xl bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden" onClick={(e) => e.stopPropagation()}>
            {/* Header */}
            <div className="flex items-center justify-between px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20">
              <div className="flex items-center gap-3">
                <Sparkles className="h-6 w-6 text-cyan-300" />
                <h2 className="text-2xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">Build a Custom Tool</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowBuildToolDialog(false)}
                className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300"
              >
                <X className="h-6 w-6 text-blue-300" />
              </button>
            </div>

            {/* Content */}
            <div className="px-8 py-6 space-y-6">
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
                  className="px-6 py-3 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors duration-300"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleBuildTool}
                  disabled={!toolDescription.trim()}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
                  <span>Build Tool</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* One-shot Dialog */}
      {showOneShotDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in-up" onClick={() => setShowOneShotDialog(false)}>
          <div className="relative w-full max-w-3xl bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] overflow-hidden" onClick={(e) => e.stopPropagation()}>
            {/* Header */}
            <div className="flex items-center justify-between px-8 py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20">
              <div className="flex items-center gap-3">
                <Sparkles className="h-6 w-6 text-cyan-300" />
                <h2 className="text-2xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">Launch One-shot</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowOneShotDialog(false)}
                className="p-2 rounded-full hover:bg-blue-500/20 transition-colors duration-300"
              >
                <X className="h-6 w-6 text-blue-300" />
              </button>
            </div>

            {/* Content */}
            <div className="px-8 py-6 space-y-6">
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-semibold text-blue-200 mb-2">
                    What do you want the agent to do?
                  </label>
                  <textarea
                    value={oneShotQuery}
                    onChange={(e) => setOneShotQuery(e.target.value)}
                    className="w-full h-32 px-4 py-3 bg-slate-800/50 border border-blue-400/30 rounded-lg text-blue-100 placeholder-blue-300/40 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none"
                    placeholder="Example: Analyze the current page and tell me the top 3 headlines..."
                    disabled={oneShotLoading}
                  />
                </div>

                {/* Response area */}
                {oneShotResponse && (
                  <div className="bg-slate-800/50 border border-blue-400/20 rounded-lg p-4 max-h-96 overflow-y-auto">
                    <p className="text-sm font-semibold text-blue-200 mb-2">Response:</p>
                    <pre className="text-sm text-blue-100/80 whitespace-pre-wrap font-mono">{oneShotResponse}</pre>
                  </div>
                )}

                {oneShotLoading && (
                  <div className="bg-blue-500/10 border border-blue-400/20 rounded-lg p-4 flex items-center gap-3">
                    <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-cyan-300"></div>
                    <p className="text-sm text-blue-100/80">Executing...</p>
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-3 pt-4 border-t border-blue-400/20">
                <button
                  type="button"
                  onClick={() => setShowOneShotDialog(false)}
                  className="px-6 py-3 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors duration-300"
                  disabled={oneShotLoading}
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleLaunchOneShot}
                  disabled={!oneShotQuery.trim() || oneShotLoading}
                  className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
                  <span>Execute</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
