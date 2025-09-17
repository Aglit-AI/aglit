import { useEffect, useMemo, useState } from 'react';

import { BotIcon, MessageIcon, ToolsIcon } from '../components/universal/CustomIcons';
import { useChatStateStore } from '../stores/chatStateStore';

interface HomePageProps {
  onNavigateToAgents?: () => void;
}

export function HomePage({ onNavigateToAgents }: HomePageProps) {
  const { createChat, setActiveChat } = useChatStateStore();
  const [currentTime, setCurrentTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  const handleCreateNewChat = async (message: string) => {
    console.log('🚀 HomePage: Starting handleCreateNewChat with message:', message);

    try {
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

  const quickLaunchCards = useMemo(
    () => [
      {
        id: 'claude-code-web-dev',
        title: 'Claude Code • Web Dev Agent',
        subtitle: 'Repo-aware Claude workspace with tooling prewired for web shipping.',
        badge: '1-click launch',
        icon: <ToolsIcon size={22} className="accent-icon" />,
        message:
          'Spin up the Claude Code Web Dev Agent. Bootstrap the environment, audit the repo, and queue a first-pass implementation plan for the current sprint feature.',
      },
      {
        id: 'claude-desktop-web-dev',
        title: 'Claude Desktop • Web Dev Agent',
        subtitle: 'Hands-on guidance for pairing with Claude Desktop in design-to-code flows.',
        badge: 'Ready in seconds',
        icon: <BotIcon size={22} className="accent-icon" />,
        message:
          'Launch a Claude Desktop Web Dev Agent. Sync context from the latest product brief, outline UI states, and generate components plus tests to match the current design system.',
      },
      {
        id: 'codex-web-dev',
        title: 'Codex • Web Dev Agent',
        subtitle: 'Full-stack implementation partner with instant local environment context.',
        badge: 'Fast build',
        icon: <MessageIcon size={22} className="accent-icon" />,
        message:
          'Start the Codex Web Dev Agent. Audit outstanding tickets, prioritize the most impactful change, and deliver code plus verification notes ready for review.',
      },
      {
        id: 'claude-research-agent',
        title: 'Claude Research • Insight Agent',
        subtitle: 'Synthesize findings from product feedback and market signals in minutes.',
        badge: 'Analysis mode',
        icon: <BotIcon size={22} className="accent-icon" />,
        message:
          'Launch the Claude Research Insight Agent. Pull the latest customer feedback, cluster key themes, and propose product bets backed by evidence.',
      },
      {
        id: 'claude-ops-incident',
        title: 'Claude Ops • Incident Response',
        subtitle: 'Structured playbooks for diagnosing and resolving production issues.',
        badge: 'On-call ready',
        icon: <ToolsIcon size={22} className="accent-icon" />,
        message:
          'Spin up the Claude Ops Incident Agent. Capture live telemetry, run the mitigation checklist, and communicate status updates to stakeholders.',
      },
      {
        id: 'openai-automation-delivery',
        title: 'OpenAI Automation • Delivery Agent',
        subtitle: 'Orchestrate CI/CD reviews, documentation, and launch comms automatically.',
        badge: 'Automation',
        icon: <MessageIcon size={22} className="accent-icon" />,
        message:
          'Start the OpenAI Automation Delivery Agent. Review merged PRs, summarize impact, and draft release notes plus rollout steps for the team.',
      },
    ],
    []
  );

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

      <div className="relative z-10 mx-auto flex h-full w-full max-w-6xl flex-col gap-4 p-6 sm:px-10 lg:px-16">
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
                  <span className="block accent-gradient-text">
                    Always on. Always for you.
                  </span>
                </h1>
                <p className="text-sm text-neutral-600 sm:text-base">
                  Transform your computer into an agent that does whatever you want, whenever you want, and wherever you are. Requires a GPT or Claude subscription to use.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => onNavigateToAgents?.()}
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

        <section className='p-6'>
          <h1 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
            <span className="block accent-gradient-text">
              Featured Agents
            </span>
          </h1>
        </section>

        <section className="flex-1 overflow-auto pb-4">
          <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 auto-rows-min content-start">
            {quickLaunchCards.map(card => (
              <button
                key={card.id}
                type="button"
                onClick={() => handleCreateNewChat(card.message)}
                className="group relative overflow-hidden rounded-3xl p-[1px] transition duration-300 hover:-translate-y-1 hover:shadow-[0_35px_60px_-30px_rgba(15,23,42,0.45)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500"
              >
                <span className="absolute inset-0 rounded-3xl accent-card-gradient" aria-hidden />
                <span
                  className="pointer-events-none absolute -top-24 right-0 h-40 w-40 translate-x-1/3 rounded-full bg-white/60 opacity-0 blur-3xl transition duration-500 group-hover:opacity-70"
                  aria-hidden
                />
                <div className="relative flex flex-col justify-between gap-4 rounded-[1.45rem] border border-white/40 dark:border-slate-800/70 bg-white/85 dark:bg-[#0e1728]/80 p-6 shadow-sm backdrop-blur">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] uppercase tracking-[0.25em] accent-chip accent-chip-strong">
                      <span className="h-1.5 w-1.5 rounded-full accent-dot" aria-hidden />
                      {card.badge}
                    </span>
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl accent-icon-wrapper">
                      {card.icon}
                    </span>
                  </div>
                  <div className="space-y-2">
                    <h3 className="text-lg font-semibold text-neutral-900">{card.title}</h3>
                    <p className="text-sm leading-relaxed text-neutral-600">{card.subtitle}</p>
                  </div>
                  <div className="inline-flex items-center gap-2 text-sm font-medium accent-link">
                    <span>Launch now</span>
                    <span aria-hidden className="accent-link-arrow">
                      →
                    </span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
