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
        icon: <ToolsIcon size={22} className="text-emerald-400" />,
        accentClass:
          'bg-gradient-to-br from-emerald-500/25 via-emerald-400/10 to-transparent border-emerald-400/30',
        message:
          'Spin up the Claude Code Web Dev Agent. Bootstrap the environment, audit the repo, and queue a first-pass implementation plan for the current sprint feature.',
      },
      {
        id: 'claude-desktop-web-dev',
        title: 'Claude Desktop • Web Dev Agent',
        subtitle: 'Hands-on guidance for pairing with Claude Desktop in design-to-code flows.',
        badge: 'Ready in seconds',
        icon: <BotIcon size={22} className="text-sky-400" />,
        accentClass:
          'bg-gradient-to-br from-sky-500/25 via-sky-400/10 to-transparent border-sky-400/30',
        message:
          'Launch a Claude Desktop Web Dev Agent. Sync context from the latest product brief, outline UI states, and generate components plus tests to match the current design system.',
      },
      {
        id: 'codex-web-dev',
        title: 'Codex • Web Dev Agent',
        subtitle: 'Full-stack implementation partner with instant local environment context.',
        badge: 'Fast build',
        icon: <MessageIcon size={22} className="text-purple-400" />,
        accentClass:
          'bg-gradient-to-br from-purple-500/25 via-purple-500/10 to-transparent border-purple-500/30',
        message:
          'Start the Codex Web Dev Agent. Audit outstanding tickets, prioritize the most impactful change, and deliver code plus verification notes ready for review.',
      },
    ],
    []
  );

  const integrationCards = useMemo(
    () => [
      {
        id: 'claude-local',
        title: 'Claude Local',
        subtitle: 'Bring models to your secure workstation with offline-ready workflows.',
        message:
          'Help me connect Claude Local to this desktop. Verify dependencies, configure port forwarding, and register the agent launcher for future 1-click sessions.',
      },
      {
        id: 'claude-web-mobile',
        title: 'Claude Web & Mobile',
        subtitle: 'Seamless cross-device handoff for in-browser and on-the-go triage.',
        message:
          'Set up Claude Web and mobile sync. Share environment links, configure notifications, and prep a quick command palette for resuming agent runs anywhere.',
      },
      {
        id: 'openai-everywhere',
        title: 'OpenAI Everywhere',
        subtitle: 'Wire OpenAI workflows into meetings, docs, terminals, and dashboards.',
        message:
          'Integrate OpenAI everywhere. Identify the highest-impact touchpoints across desktop, CLI, and collaborative docs, then stage automations with clear safety checks.',
      },
    ],
    []
  );

  return (
    <div className="relative flex min-h-full flex-col overflow-hidden">
      {/* Soft background glow */}
      <div className="absolute inset-0 -z-10 bg-gradient-to-br from-emerald-900 via-slate-950 to-indigo-950 opacity-90" />
      <div className="absolute inset-y-0 right-0 -z-10 w-2/3 bg-[radial-gradient(circle_at_top,_rgba(45,212,191,0.25),_transparent_55%)]" />
      <div className="absolute inset-y-0 left-0 -z-10 w-1/2 bg-[radial-gradient(circle_at_bottom,_rgba(56,189,248,0.22),_transparent_60%)]" />

      <div className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col gap-10 px-6 py-12 sm:px-10 lg:px-16">
        <section className="space-y-10 rounded-3xl border border-white/10 bg-white/[0.02] p-8 backdrop-blur">
          <div className="flex flex-wrap items-center gap-6">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/10 ring-1 ring-emerald-400/40">
              <BrandIcon />
            </div>
            <div className="flex-1 min-w-[200px] space-y-2">
              <p className="text-sm uppercase tracking-[0.3em] text-emerald-300/80">Launchpad</p>
              <h1 className="text-3xl font-semibold text-white sm:text-4xl">
                {getTimeBasedGreeting()}, Allen. Ready to deploy a new agent?
              </h1>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-[2fr,1fr]">
            <div className="space-y-4 text-neutral-200">
              <p className="text-lg leading-relaxed text-neutral-200/90">
                Spin up production-ready agent workspaces in a single click. Each launch kit boots
                with curated prompts, environment context, and hand-offs that match how your team
                ships.
              </p>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => onNavigateToAgents?.()}
                  className="inline-flex items-center gap-2 rounded-full bg-emerald-400 px-4 py-2 text-sm font-medium text-emerald-950 transition hover:bg-emerald-300"
                >
                  Create a custom agent
                  <span aria-hidden className="text-emerald-950">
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
                  className="inline-flex items-center gap-2 rounded-full border border-white/20 px-4 py-2 text-sm font-medium text-neutral-100 transition hover:border-white/40 hover:text-white"
                >
                  Plan an automation sprint
                  <span aria-hidden className="text-neutral-400">
                    →
                  </span>
                </button>
              </div>
            </div>
            <div className="rounded-2xl border border-white/10 bg-emerald-500/10 p-6 text-neutral-100">
              <p className="text-sm font-semibold uppercase tracking-[0.2em] text-emerald-200">
                What&#39;s new
              </p>
              <ul className="mt-3 space-y-2 text-sm text-emerald-50/90">
                <li>• Web dev starter kits now preload repo context and tests.</li>
                <li>• Claude integrations sync across desktop, web, and mobile.</li>
                <li>• OpenAI automations share playbooks with a single command.</li>
              </ul>
            </div>
          </div>
        </section>

        <section className="space-y-6">
          <div>
            <h2 className="text-xl font-semibold text-white">One-click launchpads</h2>
            <p className="mt-1 text-sm text-neutral-200/80">
              Kick off focused builders that come preloaded with environment intelligence, rituals,
              and verification steps.
            </p>
          </div>
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {quickLaunchCards.map(card => (
              <button
                key={card.id}
                type="button"
                onClick={() => handleCreateNewChat(card.message)}
                className={`group relative overflow-hidden rounded-3xl border bg-white/[0.02] p-6 text-left transition duration-300 hover:-translate-y-1 hover:border-white/30 hover:bg-white/[0.05] ${card.accentClass}`}
              >
                <div className="flex items-center gap-3 text-xs font-semibold uppercase tracking-[0.3em] text-neutral-100/70">
                  {card.icon}
                  <span>{card.badge}</span>
                </div>
                <h3 className="mt-4 text-lg font-semibold text-white">{card.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-neutral-200/80">{card.subtitle}</p>
                <div className="mt-6 inline-flex items-center gap-2 text-sm font-medium text-emerald-200 transition group-hover:text-white">
                  Launch now
                  <span aria-hidden className="text-emerald-200 group-hover:text-white">
                    →
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="space-y-6 pb-8">
          <div>
            <h2 className="text-xl font-semibold text-white">Integrate everywhere</h2>
            <p className="mt-1 text-sm text-neutral-200/80">
              Bring Claude and OpenAI into every surface—from secure local stacks to mobile
              stand-ups.
            </p>
          </div>
          <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
            {integrationCards.map(card => (
              <button
                key={card.id}
                type="button"
                onClick={() => handleCreateNewChat(card.message)}
                className="group relative overflow-hidden rounded-3xl border border-white/10 bg-white/[0.02] p-6 text-left transition duration-300 hover:-translate-y-1 hover:border-white/30 hover:bg-white/[0.06]"
              >
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-[0.25em] text-neutral-300/80">
                    Integration
                  </p>
                  <span className="rounded-full bg-white/10 px-3 py-1 text-xs text-neutral-100/70 transition group-hover:bg-white/20 group-hover:text-white">
                    Configure
                  </span>
                </div>
                <h3 className="mt-4 text-lg font-semibold text-white">{card.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-neutral-200/80">{card.subtitle}</p>
                <div className="mt-6 inline-flex items-center gap-2 text-sm font-medium text-neutral-200 transition group-hover:text-white">
                  Launch setup flow
                  <span aria-hidden className="text-neutral-400 group-hover:text-white">
                    →
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
