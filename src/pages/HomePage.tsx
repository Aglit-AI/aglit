import React, { useEffect, useMemo, useState } from 'react';

import { BrandIcon } from '../components/universal/BrandIcon';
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

  const getTimeBasedGreeting = () => {
    const hour = currentTime.getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  };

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
        icon: <ToolsIcon size={22} className="text-emerald-600" />,
        gradient: 'from-emerald-200/70 via-emerald-100/30 to-white/80',
        chipClass: 'border border-emerald-100/80 bg-emerald-50 text-emerald-700',
        iconWrapper: 'bg-emerald-500/10 text-emerald-600 ring-1 ring-emerald-500/30',
        ctaClass: 'text-emerald-600 group-hover:text-emerald-700',
        arrowClass: 'text-emerald-500 group-hover:text-emerald-700',
        dotClass: 'bg-emerald-500',
        message:
          'Spin up the Claude Code Web Dev Agent. Bootstrap the environment, audit the repo, and queue a first-pass implementation plan for the current sprint feature.',
      },
      {
        id: 'claude-desktop-web-dev',
        title: 'Claude Desktop • Web Dev Agent',
        subtitle: 'Hands-on guidance for pairing with Claude Desktop in design-to-code flows.',
        badge: 'Ready in seconds',
        icon: <BotIcon size={22} className="text-sky-600" />,
        gradient: 'from-sky-200/70 via-white/80 to-sky-100/70',
        chipClass: 'border border-sky-100/70 bg-sky-50 text-sky-700',
        iconWrapper: 'bg-sky-500/10 text-sky-600 ring-1 ring-sky-500/30',
        ctaClass: 'text-sky-600 group-hover:text-sky-700',
        arrowClass: 'text-sky-500 group-hover:text-sky-700',
        dotClass: 'bg-sky-500',
        message:
          'Launch a Claude Desktop Web Dev Agent. Sync context from the latest product brief, outline UI states, and generate components plus tests to match the current design system.',
      },
      {
        id: 'codex-web-dev',
        title: 'Codex • Web Dev Agent',
        subtitle: 'Full-stack implementation partner with instant local environment context.',
        badge: 'Fast build',
        icon: <MessageIcon size={22} className="text-purple-600" />,
        gradient: 'from-purple-200/60 via-white/85 to-indigo-100/70',
        chipClass: 'border border-purple-100/70 bg-purple-50 text-purple-700',
        iconWrapper: 'bg-purple-500/10 text-purple-600 ring-1 ring-purple-500/30',
        ctaClass: 'text-purple-600 group-hover:text-purple-700',
        arrowClass: 'text-purple-500 group-hover:text-purple-700',
        dotClass: 'bg-purple-500',
        message:
          'Start the Codex Web Dev Agent. Audit outstanding tickets, prioritize the most impactful change, and deliver code plus verification notes ready for review.',
      },
      {
        id: 'claude-research-agent',
        title: 'Claude Research • Insight Agent',
        subtitle: 'Synthesize findings from product feedback and market signals in minutes.',
        badge: 'Analysis mode',
        icon: <BotIcon size={22} className="text-amber-600" />,
        gradient: 'from-amber-200/70 via-white/80 to-amber-50/70',
        chipClass: 'border border-amber-100/70 bg-amber-50 text-amber-700',
        iconWrapper: 'bg-amber-500/10 text-amber-600 ring-1 ring-amber-500/30',
        ctaClass: 'text-amber-600 group-hover:text-amber-700',
        arrowClass: 'text-amber-500 group-hover:text-amber-700',
        dotClass: 'bg-amber-500',
        message:
          'Launch the Claude Research Insight Agent. Pull the latest customer feedback, cluster key themes, and propose product bets backed by evidence.',
      },
      {
        id: 'claude-ops-incident',
        title: 'Claude Ops • Incident Response',
        subtitle: 'Structured playbooks for diagnosing and resolving production issues.',
        badge: 'On-call ready',
        icon: <ToolsIcon size={22} className="text-rose-600" />,
        gradient: 'from-rose-200/65 via-white/85 to-rose-50/70',
        chipClass: 'border border-rose-100/70 bg-rose-50 text-rose-700',
        iconWrapper: 'bg-rose-500/10 text-rose-600 ring-1 ring-rose-500/30',
        ctaClass: 'text-rose-600 group-hover:text-rose-700',
        arrowClass: 'text-rose-500 group-hover:text-rose-700',
        dotClass: 'bg-rose-500',
        message:
          'Spin up the Claude Ops Incident Agent. Capture live telemetry, run the mitigation checklist, and communicate status updates to stakeholders.',
      },
      {
        id: 'openai-automation-delivery',
        title: 'OpenAI Automation • Delivery Agent',
        subtitle: 'Orchestrate CI/CD reviews, documentation, and launch comms automatically.',
        badge: 'Automation',
        icon: <MessageIcon size={22} className="text-indigo-600" />,
        gradient: 'from-indigo-200/65 via-white/80 to-indigo-50/70',
        chipClass: 'border border-indigo-100/70 bg-indigo-50 text-indigo-700',
        iconWrapper: 'bg-indigo-500/10 text-indigo-600 ring-1 ring-indigo-500/30',
        ctaClass: 'text-indigo-600 group-hover:text-indigo-700',
        arrowClass: 'text-indigo-500 group-hover:text-indigo-700',
        dotClass: 'bg-indigo-500',
        message:
          'Start the OpenAI Automation Delivery Agent. Review merged PRs, summarize impact, and draft release notes plus rollout steps for the team.',
      },
    ],
    []
  );

  const heroHighlights = [
    'Context-aware prompts',
    'Repo & toolchain sync',
    'Automated quality checks',
  ];
  const heroStats = [
    { label: 'Avg setup time', value: '45s', hint: 'from launch to first prompt' },
    { label: 'Playbooks shipped', value: '128', hint: 'ready-to-run templates' },
    { label: 'Live agent fleet', value: '18', hint: 'curated for this workspace' },
  ];

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {/* Soft background glow */}
      <div className="absolute inset-0 -z-10 bg-gradient-to-br from-emerald-50 via-white to-slate-100" />
      <div className="absolute inset-y-0 right-0 -z-10 w-2/3 bg-[radial-gradient(circle_at_top,_rgba(45,212,191,0.45),_transparent_55%)]" />
      <div className="absolute inset-y-0 left-0 -z-10 w-1/2 bg-[radial-gradient(circle_at_bottom,_rgba(56,189,248,0.35),_transparent_60%)]" />

      <div className="relative z-10 mx-auto flex h-full w-full max-w-6xl flex-col gap-4 p-6 sm:px-10 lg:px-16">
        <section className="relative flex-none overflow-hidden rounded-3xl border border-neutral-200/60 bg-white/80 p-6 shadow-[0_35px_60px_-25px_rgba(15,23,42,0.35)] backdrop-blur-sm sm:p-8">
          <span
            className="pointer-events-none absolute -top-24 right-12 h-56 w-56 rounded-full bg-emerald-200/60 blur-3xl"
            aria-hidden
          />
          <span
            className="pointer-events-none absolute -bottom-28 left-16 h-64 w-64 rounded-full bg-sky-200/55 blur-3xl"
            aria-hidden
          />
          <div className="relative grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-center">
            <div className="space-y-6">
              <div className="space-y-3">
                <div className="inline-flex items-center gap-2 rounded-full border border-emerald-100/70 bg-emerald-50/70 px-3 py-1 text-xs font-semibold uppercase tracking-[0.3em] text-emerald-600">
                  Live launchpad
                </div>
                <h1 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
                  {getTimeBasedGreeting()}, Allen.
                  <span className="block bg-gradient-to-r from-emerald-500 via-sky-500 to-indigo-500 bg-clip-text text-transparent">
                    Meet the featured agents redefining your delivery speed.
                  </span>
                </h1>
                <p className="text-sm text-neutral-600 sm:text-base">
                  These presets blend Claude and OpenAI workflows with repo intelligence so you can
                  launch context-rich workspaces in seconds.
                </p>
              </div>
              <ul className="flex flex-wrap gap-2">
                {heroHighlights.map(item => (
                  <li
                    key={item}
                    className="inline-flex items-center gap-2 rounded-full border border-neutral-200/80 bg-white/80 px-3 py-1 text-xs font-medium text-neutral-600 shadow-sm"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => onNavigateToAgents?.()}
                  className="inline-flex items-center gap-2 rounded-md bg-emerald-500 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-emerald-600"
                >
                  Create a custom agent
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
            <div className="relative overflow-hidden rounded-2xl border border-neutral-200/70 bg-white/80 p-6 text-left shadow-inner backdrop-blur">
              <span
                className="pointer-events-none absolute -top-10 left-10 h-24 w-24 rounded-full bg-emerald-300/40 blur-2xl"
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
                        <span className="bg-gradient-to-r from-emerald-500 via-sky-500 to-indigo-500 bg-clip-text text-transparent">
                          {stat.value}
                        </span>
                      </p>
                      <p className="text-xs text-neutral-500">{stat.hint}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="flex-1 overflow-auto pb-4">
          <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 auto-rows-min content-start">
            {quickLaunchCards.map(card => (
              <button
                key={card.id}
                type="button"
                onClick={() => handleCreateNewChat(card.message)}
                className="group relative overflow-hidden rounded-3xl p-[1px] transition duration-300 hover:-translate-y-1 hover:shadow-[0_35px_60px_-30px_rgba(15,23,42,0.45)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
              >
                <span
                  className={`absolute inset-0 rounded-3xl bg-gradient-to-br ${card.gradient}`}
                  aria-hidden
                />
                <span
                  className="pointer-events-none absolute -top-24 right-0 h-40 w-40 translate-x-1/3 rounded-full bg-white/60 opacity-0 blur-3xl transition duration-500 group-hover:opacity-70"
                  aria-hidden
                />
                <div className="relative flex flex-col justify-between gap-4 rounded-[1.45rem] border border-neutral-200/70 bg-white/90 p-6 shadow-sm backdrop-blur">
                  <div className="flex items-center justify-between">
                    <span
                      className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${card.chipClass}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${card.dotClass}`} aria-hidden />
                      {card.badge}
                    </span>
                    <span
                      className={`flex h-10 w-10 items-center justify-center rounded-xl ${card.iconWrapper}`}
                    >
                      {card.icon}
                    </span>
                  </div>
                  <div className="space-y-2">
                    <h3 className="text-lg font-semibold text-neutral-900">{card.title}</h3>
                    <p className="text-sm leading-relaxed text-neutral-600">{card.subtitle}</p>
                  </div>
                  <div className="inline-flex items-center gap-2 text-sm font-medium">
                    <span className={card.ctaClass}>Launch now</span>
                    <span aria-hidden className={card.arrowClass}>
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
