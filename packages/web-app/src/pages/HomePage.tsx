import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Cpu,
  Globe,
  Layers,
  Play,
  ShieldCheck,
  TrendingUp,
  Users,
} from 'lucide-react';
import { useCallback } from 'react';

import { DownloadSection } from '../components/DownloadSection';

const navLinks = [
  { label: 'Product', target: 'product' },
  { label: 'Solutions', target: 'solutions' },
  { label: 'Blog', target: 'blog' },
  { label: 'About', target: 'about' },
];

const featureCards = [
  {
    icon: <Layers className="h-6 w-6" />,
    title: 'Orchestrate your workflows',
    description:
      'Combine desktop actions, browser automations, and API calls into reusable agent flows—no brittle scripts required.',
  },
  {
    icon: <Cpu className="h-6 w-6" />,
    title: 'Grounded in your systems',
    description:
      'Connect internal tools through secure MCP integrations so agents act with the same context as your teammates.',
  },
  {
    icon: <ShieldCheck className="h-6 w-6" />,
    title: 'Enterprise-ready guardrails',
    description:
      'Role-based access, audit trails, and environment isolation keep sensitive data safe while your agents ship faster.',
  },
];

const workflowSteps = [
  {
    title: 'Design once',
    description: 'Describe outcomes in natural language. Aglit maps intents to best-practice agent templates and toolkits.',
  },
  {
    title: 'Deploy everywhere',
    description: 'Publish to desktop, share to your workspace, or embed inside your existing applications with one click.',
  },
  {
    title: 'Learn continuously',
    description: 'Usage analytics highlight stuck steps so you can refine prompts, expand tools, or add human-in-the-loop moments.',
  },
];

const stats = [
  { label: 'Teams automated', value: '340+' },
  { label: 'Avg. cycle time saved', value: '62%' },
  { label: 'Integrations available', value: '120+' },
];

const blogPosts = [
  {
    title: 'Inside the Agent Ops Playbook',
    excerpt: 'How high-performing teams structure automation squads and measure ROI from day one.',
    date: 'May 2, 2024',
  },
  {
    title: 'Security architecture for AI fleets',
    excerpt: 'Principles for isolating credentials, reviewing tool usage, and keeping humans in control.',
    date: 'April 16, 2024',
  },
  {
    title: 'Connecting legacy systems with MCP',
    excerpt: 'A field guide for wrapping mainframes, ERPs, and brittle APIs in minutes instead of months.',
    date: 'March 29, 2024',
  },
];

const testimonials = [
  {
    quote:
      'Aglit let our operations team spin up specialized agents overnight. The sticky workflows we could never automate are now completely hands-off.',
    author: 'Priya Malhotra',
    role: 'Head of Automation, Brightwell Logistics',
  },
  {
    quote:
      'Our engineers focus on core product again. The guardrails and analytics make scaling agents across departments painless.',
    author: 'Gabriel Ortiz',
    role: 'VP Engineering, Lattice Labs',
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
    <div className="relative flex min-h-screen flex-col overflow-hidden text-neutral-900">
      <div className="absolute inset-0 -z-10 bg-gradient-to-br from-sky-50 via-white to-slate-100" aria-hidden />
      <div className="absolute inset-y-0 right-0 -z-10 w-2/3 bg-[radial-gradient(circle_at_top,_rgba(56,189,248,0.45),_transparent_55%)]" aria-hidden />
      <div className="absolute inset-y-0 left-0 -z-10 w-1/2 bg-[radial-gradient(circle_at_bottom,_rgba(37,99,235,0.35),_transparent_60%)]" aria-hidden />
      <span className="pointer-events-none absolute top-6 left-[-60px] h-64 w-64 rounded-full bg-sky-200/50 blur-3xl sm:left-16" aria-hidden />
      <span className="pointer-events-none absolute top-24 right-[-80px] h-72 w-72 rounded-full bg-indigo-200/40 blur-3xl sm:right-10" aria-hidden />
      <span className="pointer-events-none absolute bottom-[-160px] left-1/3 h-80 w-80 rounded-full bg-sky-300/35 blur-[110px]" aria-hidden />
      <span className="pointer-events-none absolute top-[28rem] left-[-120px] h-72 w-72 rounded-full bg-indigo-200/35 blur-3xl" aria-hidden />
      <span className="pointer-events-none absolute top-[48rem] right-[-160px] h-80 w-80 rounded-full bg-sky-200/40 blur-[110px]" aria-hidden />
      <span className="pointer-events-none absolute top-[68rem] left-1/4 h-72 w-72 rounded-full bg-indigo-300/35 blur-3xl" aria-hidden />
      <span className="pointer-events-none absolute top-[88rem] right-1/3 h-80 w-80 rounded-full bg-sky-300/35 blur-[120px]" aria-hidden />

      <header className="sticky top-0 z-40 px-4 pt-4 sm:px-8 lg:px-12">
        <div className="mx-auto w-full max-w-6xl space-y-2">
          <div className="flex items-center justify-between gap-6 rounded-2xl border border-white/70 bg-white/80 px-4 py-3 shadow-[0_20px_45px_-20px_rgba(15,23,42,0.45)] backdrop-blur-xl sm:px-6">
            <button
              type="button"
              onClick={() => handleAnchorClick('home')}
              className="flex items-center gap-2 text-left"
            >
              <div className="flex h-8 w-8 items-center justify-center">
                <img
                  src="/logo.png"
                  alt="Aglit AI logo"
                  className="h-6 w-6 object-contain"
                />
              </div>
              <span className="text-base font-semibold uppercase tracking-[0.3em] text-neutral-900">
                Aglit AI
              </span>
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
          </div>

          <div className="block rounded-2xl border border-white/70 bg-white/80 px-3 py-2 shadow-[0_18px_40px_-22px_rgba(15,23,42,0.45)] backdrop-blur md:hidden">
            <div className="flex items-center gap-3 overflow-x-auto text-sm font-medium text-neutral-600">
              {navLinks.map(link => (
                <button
                  key={link.target}
                  type="button"
                  onClick={() => handleAnchorClick(link.target)}
                  className="whitespace-nowrap rounded-full border border-neutral-200 px-3 py-1 transition-colors hover:border-neutral-300 hover:text-neutral-900"
                >
                  {link.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => handleAnchorClick('download')}
                className="whitespace-nowrap rounded-full bg-gradient-to-r from-sky-500 to-indigo-500 px-3 py-1 text-white shadow-sm"
              >
                Download
              </button>
            </div>
          </div>
        </div>
      </header>

      <main id="home" className="flex-1 pb-24">
        <section className="relative overflow-hidden pb-20 pt-16 sm:pt-24">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-12 px-6 sm:px-10 lg:px-16">
            <div className="max-w-3xl space-y-6">
              <h1 className="text-3xl font-semibold leading-tight text-neutral-900 sm:text-4xl lg:text-5xl">
                <span className="block accent-gradient-text">Always on. Always for you.</span>
              </h1>
              <p className="text-base text-neutral-600 sm:text-lg">
              Transform your computer into an agent that does whatever you want, whenever you
              want, and wherever you are. Requires a GPT, Claude, Gemini, or xAI subscription to use.              </p>
              <div className="flex flex-col gap-3 sm:flex-row">
              <button
                  type="button"
                  onClick={() => handleAnchorClick('download')}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-500 px-5 py-3 text-sm font-semibold text-white shadow-lg transition hover:from-sky-600 hover:to-indigo-600"
                >
                  Download Now
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handleLearnMore}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-5 py-3 text-sm font-medium text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:text-neutral-900"
                >
                  <Play className="h-4 w-4" />
                  Watch a Tutorial
                </button>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              {stats.map(stat => (
                <div
                  key={stat.label}
                  className="rounded-2xl border border-white/70 bg-white/80 p-5 text-center shadow-sm backdrop-blur"
                >
                  <p className="text-2xl font-semibold text-neutral-900 sm:text-3xl">{stat.value}</p>
                  <p className="text-sm text-neutral-500">{stat.label}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="product" className="relative py-16 sm:py-20">
          <span className="pointer-events-none absolute -top-20 left-[-120px] h-72 w-72 rounded-full bg-indigo-200/35 blur-3xl" aria-hidden />
          <span className="pointer-events-none absolute bottom-[-180px] right-[-160px] h-80 w-80 rounded-full bg-sky-200/35 blur-[110px]" aria-hidden />
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 sm:px-10 lg:px-16">
            <div className="max-w-2xl space-y-3">
              <h2 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
                Power every role with a shared agent foundation
              </h2>
              <p className="text-base text-neutral-600">
                Launch curated agent libraries for different teams while keeping underlying tools, prompts, and safeguards consistent.
              </p>
            </div>

            <div className="grid gap-6 md:grid-cols-3">
              {featureCards.map(card => (
                <div
                  key={card.title}
                  className="group relative overflow-hidden rounded-3xl border border-white/60 bg-white/85 p-6 shadow-sm transition duration-300 hover:-translate-y-1 hover:shadow-xl backdrop-blur"
                >
                  <span className="absolute inset-0 -z-10 bg-gradient-to-br from-sky-200/40 via-transparent to-indigo-200/40 opacity-0 transition duration-300 group-hover:opacity-100" aria-hidden />
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-sky-100 text-sky-600">
                    {card.icon}
                  </div>
                  <h3 className="mt-5 text-lg font-semibold text-neutral-900">{card.title}</h3>
                  <p className="mt-2 text-sm text-neutral-600">{card.description}</p>
                  <button
                    type="button"
                    className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-sky-600 transition hover:text-sky-700"
                    onClick={handleLearnMore}
                  >
                    Explore capabilities
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="solutions" className="relative py-16 sm:py-20">
          <span className="pointer-events-none absolute -top-24 right-[-140px] h-72 w-72 rounded-full bg-sky-200/40 blur-3xl" aria-hidden />
          <span className="pointer-events-none absolute bottom-[-160px] left-[-120px] h-80 w-80 rounded-full bg-indigo-200/35 blur-[110px]" aria-hidden />
          <div className="mx-auto w-full max-w-6xl px-6 sm:px-10 lg:px-16">
            <div className="grid gap-10 lg:grid-cols-[1.1fr_0.9fr] lg:items-center">
              <div className="space-y-6">
                <span className="inline-flex items-center gap-2 rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-xs font-semibold uppercase tracking-[0.2em] text-sky-600">
                  How it works
                </span>
                <h2 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">
                  From idea to production agent in days—not quarters
                </h2>
                <p className="text-base text-neutral-600">
                  Aglit keeps builders, operators, and approvers in lockstep. Ship new capabilities fast, stay compliant, and give teams visibility into every automated decision.
                </p>
                <div className="space-y-5">
                  {workflowSteps.map((step, index) => (
                    <div key={step.title} className="flex gap-4">
                      <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-sky-500 to-indigo-500 text-sm font-semibold text-white">
                        {`0${index + 1}`}
                      </div>
                      <div>
                        <h3 className="text-base font-semibold text-neutral-900">{step.title}</h3>
                        <p className="text-sm text-neutral-600">{step.description}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-5 rounded-3xl border border-white/60 bg-white/85 p-6 shadow-sm backdrop-blur">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-100 text-indigo-600">
                    <Users className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-neutral-900">Cross-functional collaboration</p>
                    <p className="text-xs text-neutral-500">Share blueprints, review prompts, capture approvals.</p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-100 text-sky-600">
                    <TrendingUp className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-neutral-900">Real-time observability</p>
                    <p className="text-xs text-neutral-500">Replay runs, inspect tool usage, and tune outcomes live.</p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-600">
                    <CheckCircle2 className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-neutral-900">Compliance out of the box</p>
                    <p className="text-xs text-neutral-500">Granular permissions and full audit trails for every agent.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleLearnMore}
                  className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-indigo-600 transition hover:text-indigo-700"
                >
                  Download the guide
                  <BookOpen className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </section>

        <section className="relative py-16 sm:py-20">
          <span className="pointer-events-none absolute top-[-60px] left-1/4 h-72 w-72 rounded-full bg-sky-200/40 blur-3xl" aria-hidden />
          <span className="pointer-events-none absolute bottom-[-180px] right-[-160px] h-80 w-80 rounded-full bg-indigo-200/40 blur-[120px]" aria-hidden />
          <div className="mx-auto w-full max-w-6xl px-6 sm:px-10 lg:px-16">
            <div className="rounded-3xl border border-white/60 bg-white/85 p-10 shadow-sm backdrop-blur">
              <div className="grid gap-8 md:grid-cols-2">
                {testimonials.map(testimonial => (
                  <blockquote key={testimonial.author} className="flex h-full flex-col justify-between gap-4">
                    <p className="text-base text-neutral-700">
                      “{testimonial.quote}”
                    </p>
                    <div>
                      <p className="text-sm font-semibold text-neutral-900">{testimonial.author}</p>
                      <p className="text-xs text-neutral-500">{testimonial.role}</p>
                    </div>
                  </blockquote>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section id="download" className="relative py-16 sm:py-20">
          <span className="pointer-events-none absolute -top-24 right-[-140px] h-72 w-72 rounded-full bg-sky-200/40 blur-3xl" aria-hidden />
          <span className="pointer-events-none absolute bottom-[-180px] left-[-120px] h-80 w-80 rounded-full bg-indigo-200/35 blur-[110px]" aria-hidden />
          <div className="mx-auto w-full max-w-6xl px-6 sm:px-10 lg:px-16">
            <DownloadSection />
          </div>
        </section>

        <section id="blog" className="relative py-16 sm:py-20">
          <span className="pointer-events-none absolute -top-24 left-[-140px] h-72 w-72 rounded-full bg-indigo-200/40 blur-3xl" aria-hidden />
          <span className="pointer-events-none absolute bottom-[-180px] right-[-160px] h-80 w-80 rounded-full bg-sky-200/35 blur-[110px]" aria-hidden />
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 sm:px-10 lg:px-16">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">From the Aglit team</h2>
                <p className="text-base text-neutral-600">Insights on scaling responsible automation across the enterprise.</p>
              </div>
              <button
                type="button"
                onClick={handleLearnMore}
                className="inline-flex items-center gap-2 text-sm font-semibold text-sky-600 transition hover:text-sky-700"
              >
                Visit the blog
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>

            <div className="grid gap-6 md:grid-cols-3">
              {blogPosts.map(post => (
                <article
                  key={post.title}
                  className="group flex h-full flex-col justify-between rounded-3xl border border-white/60 bg-white/85 p-6 shadow-sm transition duration-300 hover:-translate-y-1 hover:shadow-xl backdrop-blur"
                >
                  <div className="space-y-3">
                    <p className="text-xs uppercase tracking-[0.2em] text-neutral-400">{post.date}</p>
                    <h3 className="text-lg font-semibold text-neutral-900">{post.title}</h3>
                    <p className="text-sm text-neutral-600">{post.excerpt}</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleLearnMore}
                    className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-indigo-600 transition hover:text-indigo-700"
                  >
                    Read more
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="about" className="relative pb-32 pt-16">
          <span className="pointer-events-none absolute -top-24 right-[-140px] h-72 w-72 rounded-full bg-sky-200/40 blur-3xl" aria-hidden />
          <span className="pointer-events-none absolute bottom-[-180px] left-[-120px] h-80 w-80 rounded-full bg-indigo-200/35 blur-[110px]" aria-hidden />
          <div className="mx-auto grid w-full max-w-6xl gap-10 px-6 sm:px-10 lg:grid-cols-[1.1fr_0.9fr] lg:px-16">
            <div className="space-y-6">
              <span className="inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-semibold uppercase tracking-[0.2em] text-indigo-600">
                About us
              </span>
              <h2 className="text-2xl font-semibold text-neutral-900 sm:text-3xl">We believe every teammate deserves an agent co-pilot</h2>
              <p className="text-base text-neutral-600">
                Aglit started as a group of operators tired of brittle automations. We bring product, security, and research experts together to craft agents that understand your business—without compromising trust.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-2xl border border-white/60 bg-white/85 p-5 shadow-sm backdrop-blur">
                  <p className="text-2xl font-semibold text-neutral-900">48 teammates</p>
                  <p className="text-sm text-neutral-500">Distributed across San Francisco, New York, and London.</p>
                </div>
                <div className="rounded-2xl border border-white/60 bg-white/85 p-5 shadow-sm backdrop-blur">
                  <p className="text-2xl font-semibold text-neutral-900">Backed by</p>
                  <p className="text-sm text-neutral-500">SignalFire, Sequoia Angels, and operator founders from Atlassian & Datadog.</p>
                </div>
              </div>
            </div>

            <div className="rounded-3xl border border-white/60 bg-white/85 p-6 shadow-sm backdrop-blur">
              <div className="flex flex-col gap-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-100 text-sky-600">
                    <Globe className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-neutral-900">Global-first</p>
                    <p className="text-xs text-neutral-500">Inclusive hiring across time zones fuels around-the-clock progress.</p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-600">
                    <Users className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-neutral-900">Customer-obsessed</p>
                    <p className="text-xs text-neutral-500">Every employee ships playbooks alongside product features.</p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-100 text-indigo-600">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-neutral-900">Secure by design</p>
                    <p className="text-xs text-neutral-500">We partner with enterprise CISOs to harden the platform together.</p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleLearnMore}
                  className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-sky-600 transition hover:text-sky-700"
                >
                  Meet the team
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="fixed inset-x-0 bottom-0 border-t border-white/10 bg-gradient-to-r from-slate-900 via-slate-950 to-slate-900 text-neutral-300 shadow-[0_-20px_45px_-25px_rgba(15,23,42,0.65)]">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 py-6 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-10 lg:px-16">
          <p className="text-neutral-300">© {new Date().getFullYear()} Aglit AI. All rights reserved.</p>
          <div className="flex flex-wrap items-center gap-4 text-neutral-400">
            <button type="button" onClick={handleLearnMore} className="transition-colors hover:text-neutral-200">
              Privacy
            </button>
            <button type="button" onClick={handleLearnMore} className="transition-colors hover:text-neutral-200">
              Terms
            </button>
            <button type="button" onClick={handleLearnMore} className="transition-colors hover:text-neutral-200">
              Support
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
