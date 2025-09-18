import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useCallback } from 'react';

import { DownloadSection } from '../components/DownloadSection';

const navLinks = [
  { label: 'Product', target: 'product' },
  { label: 'Use cases', target: 'use-cases' },
  { label: 'Security', target: 'security' },
  { label: 'About', target: 'about' },
];

interface Metric {
  value: string;
  label: string;
}

const heroMetrics: Metric[] = [
  { value: '12k+', label: 'secured agent runs / day' },
  { value: '48 hrs', label: 'avg. pilot launch time' },
  { value: '4.9 / 5', label: 'customer rollout score' },
];

interface FeatureCard {
  icon: LucideIcon;
  title: string;
  description: string;
}

const featureCards: FeatureCard[] = [
  {
    icon: ShieldCheck,
    title: 'Controls that travel with agents',
    description:
      'Enforce identity, permissions, and audit trails across desktop, browser, and API automations with one policy layer.',
  },
  {
    icon: Users,
    title: 'Designed with operators and IT',
    description:
      'Give every stakeholder a shared view of playbooks, run history, and approvals so collaboration stays tight.',
  },
  {
    icon: Sparkles,
    title: 'Practical from day one',
    description:
      'Start with curated playbooks, connect your systems, and iterate quickly with analytics that surface drift.',
  },
];

const assurancePoints = [
  'Self-healing playbooks with built-in runbooks and change tracking.',
  'Session isolation keeps credentials and data scoped to each agent task.',
  'Human-in-the-loop steps and approvals where compliance requires it.',
];

const useCaseHighlights = [
  {
    heading: 'Finance & Ops',
    body: 'Auto-reconcile ledgers, sync billing systems, and prep close reviews with point-in-time visibility.',
  },
  {
    heading: 'Customer teams',
    body: 'Resolve issues end-to-end by blending browser actions, desktop tooling, and knowledge-base updates.',
  },
  {
    heading: 'Security & IT',
    body: 'Provision sandboxes, rotate secrets, and monitor agent behaviour with guardrails that pass audits.',
  },
];

export function HomePage() {
  const handleAnchorClick = useCallback((target: string) => {
    const el = document.getElementById(target);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  const handleLearnMore = useCallback(() => {
    window.open('https://docs.aglit.ai', '_blank');
  }, []);

  return (
    <div className="relative flex min-h-screen flex-col bg-white text-neutral-900">
      <header className="sticky top-0 z-40 border-b border-neutral-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-4 sm:px-10">
          <button
            type="button"
            onClick={() => handleAnchorClick('home')}
            className="flex items-center gap-3"
          >
            <img src="./logo.png" alt="Aglit AI logo" className="h-8 w-8 object-contain" />
            <span className="text-sm font-semibold uppercase tracking-[0.32em] text-neutral-800">Aglit</span>
          </button>

          <nav className="hidden items-center gap-8 text-sm font-medium text-neutral-600 md:flex">
            {navLinks.map(link => (
              <button
                key={link.target}
                type="button"
                onClick={() => handleAnchorClick(link.target)}
                className="transition-colors hover:text-neutral-900"
              >
                {link.label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            onClick={() => handleAnchorClick('download')}
            className="hidden rounded-full border border-neutral-200 px-4 py-2 text-sm font-semibold text-neutral-700 transition hover:border-neutral-300 hover:text-neutral-900 sm:block"
          >
            Download
          </button>
        </div>
      </header>

      <main id="home" className="flex-1">
        <section className="relative overflow-hidden pb-16 pt-20 sm:pb-24 sm:pt-28">
          <div className="absolute inset-x-0 top-0 -z-10 h-full bg-gradient-to-b from-sky-50 via-white to-white" aria-hidden />
          <div className="mx-auto grid w-full max-w-6xl gap-12 px-6 sm:px-10 lg:grid-cols-[1.05fr_0.95fr]">
            <div className="space-y-8">
              <span className="inline-flex items-center gap-2 rounded-full bg-sky-500/10 px-4 py-2 text-xs font-semibold uppercase tracking-[0.34em] text-sky-600">
                Enterprise agents without the guesswork
              </span>
              <h1 className="text-3xl font-semibold leading-tight text-neutral-900 sm:text-4xl lg:text-[2.75rem] lg:leading-[1.1]">
                Launch copilots you can trust, across every high-stakes workflow.
              </h1>
              <p className="max-w-xl text-base text-neutral-600 sm:text-lg">
                Aglit aligns operators, IT, and security around one automation stack. Ship AI-powered assistants in days, keep humans in the loop, and satisfy your compliance partners from the start.
              </p>

              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
                <button
                  type="button"
                  onClick={() => handleAnchorClick('download')}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-500 px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-sky-600"
                >
                  Get the desktop app
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handleLearnMore}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-5 py-3 text-sm font-medium text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:text-neutral-900"
                >
                  <BookOpen className="h-4 w-4" />
                  See documentation
                </button>
              </div>
            </div>

            <div className="rounded-3xl border border-neutral-200 bg-white p-8 shadow-[0_32px_70px_-38px_rgba(15,23,42,0.35)]">
              <div className="space-y-6">
                <div className="space-y-2">
                  <p className="text-sm font-semibold text-neutral-900">Launch checklist</p>
                  <p className="text-xs text-neutral-500">Kick off with ready-made playbooks, guided security reviews, and shared runbooks.</p>
                </div>
                <ul className="space-y-3 text-sm text-neutral-700">
                  {assurancePoints.map(point => (
                    <li key={point} className="flex items-start gap-3">
                      <span className="mt-1 flex h-5 w-5 items-center justify-center rounded-full bg-sky-500/10 text-sky-600">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      </span>
                      <span>{point}</span>
                    </li>
                  ))}
                </ul>
                <div className="grid gap-3 sm:grid-cols-3">
                  {heroMetrics.map(metric => (
                    <div key={metric.label} className="rounded-2xl border border-neutral-200 bg-neutral-50 px-4 py-3">
                      <p className="text-lg font-semibold text-neutral-900 sm:text-xl">{metric.value}</p>
                      <p className="mt-1 text-[11px] uppercase tracking-[0.28em] text-neutral-400">{metric.label}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="product" className="py-16 sm:py-20">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 sm:px-10">
            <div className="max-w-2xl space-y-3">
              <h2 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">Why teams choose Aglit</h2>
              <p className="text-base text-neutral-600">
                Ship automations with confidence. Everything from policy controls to replayable telemetry is built in, so you stay compliant while moving fast.
              </p>
            </div>

            <div className="grid gap-6 md:grid-cols-3">
              {featureCards.map(card => {
                const Icon = card.icon;

                return (
                  <article
                    key={card.title}
                    className="rounded-3xl border border-neutral-200 bg-white p-6 shadow-[0_20px_45px_-32px_rgba(15,23,42,0.35)] transition duration-200 hover:-translate-y-1 hover:shadow-[0_24px_55px_-32px_rgba(15,23,42,0.4)]"
                  >
                    <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-neutral-900/90 text-white">
                      <Icon className="h-5 w-5" />
                    </span>
                    <h3 className="mt-5 text-lg font-semibold text-neutral-900">{card.title}</h3>
                    <p className="mt-2 text-sm text-neutral-600">{card.description}</p>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section id="use-cases" className="py-16 sm:py-20">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 sm:px-10">
            <div className="grid gap-10 lg:grid-cols-[1.05fr_0.95fr]">
              <div className="space-y-4">
                <h2 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">Where Aglit delivers the most impact</h2>
                <p className="text-sm text-neutral-600 sm:text-base">
                  Pair agents with the systems and policies your teams already rely on. Each rollout comes with a shared playbook so adoption stays consistent.
                </p>
              </div>

              <div className="grid gap-4 text-sm text-neutral-600">
                {useCaseHighlights.map(highlight => (
                  <div key={highlight.heading} className="rounded-2xl border border-neutral-200 bg-white px-5 py-4">
                    <p className="text-sm font-semibold text-neutral-900">{highlight.heading}</p>
                    <p className="mt-1 text-neutral-600">{highlight.body}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section id="security" className="py-16 sm:py-20">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 sm:px-10">
            <div className="rounded-[28px] border border-neutral-200 bg-white p-10 shadow-[0_30px_70px_-45px_rgba(15,23,42,0.3)] sm:p-12">
              <div className="space-y-6 sm:text-center">
                <span className="inline-flex items-center gap-2 rounded-full bg-sky-500/10 px-3 py-1 text-xs font-semibold uppercase tracking-[0.32em] text-sky-600">
                  Security-first launch pack
                </span>
                <h2 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">Ready to orchestrate your hardest workflows?</h2>
                <p className="mx-auto max-w-2xl text-sm text-neutral-600 sm:text-base">
                  We partner with your operators, IT, and security teams to connect systems, map guardrails, and ship the first production-ready agents in under 48 hours.
                </p>
                <div className="flex flex-col items-center gap-3 sm:flex-row sm:justify-center sm:gap-4">
                  <button
                    type="button"
                    onClick={() => handleAnchorClick('download')}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-500 px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-sky-600"
                  >
                    Start a pilot
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={handleLearnMore}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-5 py-3 text-sm font-medium text-neutral-700 transition hover:border-neutral-300 hover:text-neutral-900"
                  >
                    Talk to an expert
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="download" className="py-16 sm:py-20">
          <div className="mx-auto w-full max-w-6xl px-6 sm:px-10">
            <DownloadSection />
          </div>
        </section>

        <section id="about" className="pb-24 pt-16">
          <div className="mx-auto grid w-full max-w-6xl gap-10 px-6 sm:px-10 lg:grid-cols-[1.05fr_0.95fr]">
            <div className="space-y-6">
              <span className="inline-flex items-center gap-2 rounded-full border border-neutral-200 bg-neutral-100 px-3 py-1 text-xs font-semibold uppercase tracking-[0.2em] text-neutral-600">
                About Aglit
              </span>
              <h2 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">A team that knows enterprise automation</h2>
              <p className="text-base text-neutral-600">
                We’ve led automation programs at global companies. Aglit blends that operational experience with modern guardrails so every team can rely on agents without creating risk.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-2xl border border-neutral-200 bg-white p-5">
                  <p className="text-2xl font-semibold text-neutral-900">48 teammates</p>
                  <p className="text-sm text-neutral-500">Located in San Francisco, New York, Austin, and London.</p>
                </div>
                <div className="rounded-2xl border border-neutral-200 bg-white p-5">
                  <p className="text-2xl font-semibold text-neutral-900">Backed by</p>
                  <p className="text-sm text-neutral-500">SignalFire, Sequoia Angels, and operator founders from Atlassian & Datadog.</p>
                </div>
              </div>
            </div>

            <div className="rounded-3xl border border-neutral-200 bg-white p-6 shadow-[0_22px_60px_-40px_rgba(15,23,42,0.3)]">
              <div className="flex flex-col gap-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-sky-500/10 text-sky-600">
                    <Users className="h-5 w-5" />
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-neutral-900">Customer-first roadmap</p>
                    <p className="text-xs text-neutral-500">Every release ships alongside playbooks and change logs your teams can adopt immediately.</p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600">
                    <ShieldCheck className="h-5 w-5" />
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-neutral-900">Security in the loop</p>
                    <p className="text-xs text-neutral-500">We iterate directly with your security leads on isolation, approvals, and monitoring.</p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleLearnMore}
                  className="mt-2 inline-flex items-center gap-2 text-sm font-semibold text-sky-600 transition hover:text-sky-700"
                >
                  Meet the team
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-neutral-200 bg-white text-neutral-500">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 py-6 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-10">
          <p>© {new Date().getFullYear()} Aglit AI. All rights reserved.</p>
          <div className="flex flex-wrap items-center gap-4">
            <button type="button" onClick={handleLearnMore} className="transition-colors hover:text-neutral-700">
              Privacy
            </button>
            <button type="button" onClick={handleLearnMore} className="transition-colors hover:text-neutral-700">
              Terms
            </button>
            <button type="button" onClick={handleLearnMore} className="transition-colors hover:text-neutral-700">
              Support
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
