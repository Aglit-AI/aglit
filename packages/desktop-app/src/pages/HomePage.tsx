import { GradientButton } from '@/components/universal/GradientButton';
import { useAgentStore } from '@/stores/agentStore';
import { useAgentUiStore } from '@/stores/agentUiStore';
import { useChatStateStore } from '@/stores/chatStateStore';
import { HardDrive, Settings, Upload } from 'lucide-react';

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
        return !agent.id.startsWith('hidden-');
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

  const heroStats = [
    { label: '# Agents', value: '5', hint: 'from launch to first prompt' },
    { label: '# Convos', value: '128', hint: 'ready-to-run templates' },
    { label: 'Live agent fleet', value: '18', hint: 'curated for this workspace' },
  ];

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {/* Soft background glow */}
      <div className="absolute inset-0 -z-10 bg-gradient-to-br from-sky-50 via-white to-slate-100" />
      <div className="absolute inset-y-0 right-0 -z-10 w-2/3 bg-[radial-gradient(circle_at_top,_rgba(56,189,248,0.45),_transparent_55%)]" />
      <div className="absolute inset-y-0 left-0 -z-10 w-1/2 bg-[radial-gradient(circle_at_bottom,_rgba(37,99,235,0.35),_transparent_60%)]" />

      <div className="relative z-10 mx-auto flex h-full w-full max-w-6xl flex-col justify-center gap-6 p-6 sm:px-10 lg:px-16">
        <section className="relative flex-none overflow-hidden rounded-3xl border border-neutral-200/60 bg-white/80 p-6 shadow-[0_35px_60px_-25px_rgba(15,23,42,0.35)] backdrop-blur-sm sm:p-8">
          <span
            className="pointer-events-none absolute -top-24 right-12 h-56 w-56 rounded-full bg-sky-200/60 blur-3xl"
            aria-hidden
          />
          <span
            className="pointer-events-none absolute -bottom-28 left-16 h-64 w-64 rounded-full bg-indigo-200/55 blur-3xl"
            aria-hidden
          />
          <div className="relative grid gap-6  lg:items-center">
            <div className="space-y-6">
              <div className="space-y-3">
                <div className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs uppercase tracking-[0.3em] accent-chip ">
                  Aglit AI
                </div>
                <h1 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
                  <span className="block">Always on. Always for you.</span>
                </h1>
                <p className="text-sm text-neutral-600 sm:text-base">
                  Transform your computer into an agent that does whatever you want, whenever you
                  want, and wherever you are. Requires a GPT, Claude, Gemini, or xAI subscription to use.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onNavigateToAgents}
                  className="inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium shadow-sm transition accent-button"
                >
                  Create an agent
                  <span aria-hidden className="text-white">
                    →
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleCreateNewChat(
                      "Open a fresh strategy session to plan which agent launch will unblock this week's deliverables."
                    )
                  }
                  className="inline-flex items-center gap-2 rounded-md border border-neutral-200 px-4 py-2 text-sm font-medium text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:text-neutral-900"
                >
                  Plan an automation sprint
                  <span aria-hidden className="text-neutral-500">
                    →
                  </span>
                </button>
              </div>
            </div>
            {/* <div className="relative overflow-hidden rounded-2xl border border-neutral-200/70 bg-white/80 p-6 text-left shadow-inner backdrop-blur">
              <span
                className="pointer-events-none absolute -top-10 left-10 h-24 w-24 rounded-full bg-sky-300/40 blur-2xl"
                aria-hidden
              />
              <span
                className="pointer-events-none absolute bottom-0 right-0 h-28 w-28 translate-x-1/3 translate-y-1/3 rounded-full bg-indigo-300/30 blur-2xl"
                aria-hidden
              />
              <div className="relative space-y-4">
                <p className="text-xs font-semibold uppercase tracking-[0.25em] text-neutral-500">
                  Launch metrics
                </p>
                <div className="grid gap-4 sm:grid-cols-3">
                  {heroStats.map(stat => (
                    <div key={stat.label} className="space-y-1">
                      <p className="text-[0.7rem] uppercase tracking-[0.25em] text-neutral-400">
                        {stat.label}
                      </p>
                      <p className="text-xl font-semibold text-neutral-900">
                        <span className="accent-gradient-text">
                          {stat.value}
                        </span>
                      </p>
                      <p className="text-xs text-neutral-500">{stat.hint}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div> */}
          </div>
        </section>

        <section className="p-6">
          <h1 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
            <span className="block accent-gradient-text">Featured Agents</span>
          </h1>
        </section>

        <section className="flex-1 overflow-hidden pb-3">
          <div className="relative -mx-6 sm:-mx-10 lg:-mx-16">
            <div className="flex gap-3 overflow-x-auto px-6 pb-3 sm:px-10 lg:px-16">
              {featuredAgents.length === 0 ? (
                <div className="flex min-h-[200px] w-full items-center justify-center rounded-3xl border border-dashed border-neutral-300 bg-white/70 p-6 text-center text-sm text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900/40 dark:text-neutral-300">
                  <div className="space-y-2 max-w-md">
                    <p>Your workspace doesn&apos;t have any agents yet.</p>
                    <button
                      type="button"
                      onClick={onNavigateToAgents}
                      className="inline-flex items-center gap-2 rounded-md border border-neutral-200 bg-white px-4 py-2 text-sm font-medium text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:text-neutral-900 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:border-neutral-600"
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
                      className="group relative flex min-w-[360px] sm:min-w-[400px] max-w-[450px] flex-1 basis-[360px] snap-start overflow-hidden rounded-3xl p-[1px] transition duration-300 hover:-translate-y-1 hover:shadow-[0_35px_60px_-30px_rgba(15,23,42,0.45)]"
                    >
                      <span
                        className="absolute inset-0 rounded-3xl accent-card-gradient"
                        aria-hidden
                      />
                      <span
                        className="pointer-events-none absolute -top-24 right-0 h-40 w-40 translate-x-1/3 rounded-full bg-white/60 opacity-0 blur-3xl transition duration-500 group-hover:opacity-70"
                        aria-hidden
                      />
                      <div className="relative flex h-full w-full flex-col gap-4 rounded-[1.45rem] border border-white/40 bg-white/85 p-5 shadow-sm backdrop-blur dark:border-slate-800/70 dark:bg-[#0e1728]/80">
                        <div className="flex items-center gap-3">
                          {agent.picture ? (
                            <img
                              src={agent.picture}
                              alt={agent.name}
                              className="h-10 w-10 flex-shrink-0 rounded-xl object-cover shadow-sm"
                            />
                          ) : (
                            <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-sky-100 text-xs font-semibold text-sky-600 dark:bg-sky-900/30 dark:text-sky-200">
                              {initials}
                            </div>
                          )}
                          <div className="flex flex-1 flex-col">
                            <h3 className="text-base font-semibold text-neutral-900 dark:text-white">
                              {agent.name}
                            </h3>
                            {tags.length > 0 && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                {tags.map(tag => (
                                  <span
                                    key={`${agent.id}-${tag}`}
                                    className="rounded-full border border-neutral-200 bg-neutral-100 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-neutral-500 dark:border-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-300"
                                  >
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>

                        <p className="text-sm leading-relaxed text-neutral-600 dark:text-neutral-300">
                          {displayDescription}
                        </p>

                        <div className="mt-auto flex items-center justify-between gap-2.5">
                          <GradientButton
                            variant="primary-light"
                            size="md"
                            className="shine-button"
                            onClick={() => handleAgentAction(agent.id, 'enableRemotely')}
                          >
                            {remoteConfigStatus[agent.id] ? (
                              <>
                                <Settings size={18} />
                                Remote Configuration
                              </>
                            ) : (
                              <>
                                <Upload size={18} />
                                Enable remotely
                              </>
                            )}
                          </GradientButton>
                          <GradientButton
                            variant="secondary"
                            size="md"
                            onClick={() => handleAgentAction(agent.id, 'enableLocally')}
                          >
                            <HardDrive size={16} />
                            Local Test
                          </GradientButton>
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
  );
}
