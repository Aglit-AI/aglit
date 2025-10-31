import type { ComponentType } from 'react'

import { Globe, Plug, Smartphone, Terminal, X } from './icons'

export type ToolBuilderType = 'browser' | 'shell' | 'app' | 'mcp'

type ToolBuilderModalProps = {
  isOpen: boolean
  onClose: () => void
  onSelect: (type: ToolBuilderType) => void
}

type ToolOption = {
  id: ToolBuilderType
  title: string
  description: string
  icon: ComponentType<{ className?: string }>
  gradient: string
  shadow: string
  accent: string
  examples: string[]
}

export function ToolBuilderModal({ isOpen, onClose, onSelect }: ToolBuilderModalProps) {
  if (!isOpen) {
    return null
  }

  const toolOptions: ToolOption[] = [
    {
      id: 'browser',
      title: 'Browser Tool',
      description: 'Record or author browser flows to automate any web application.',
      icon: Globe,
      gradient: 'from-blue-600 via-blue-500 to-sky-500',
      shadow: 'shadow-[0_0_45px_rgba(59,130,246,0.45)] hover:shadow-[0_0_70px_rgba(59,130,246,0.75)]',
      accent: 'text-sky-300',
      examples: ['Web automations', 'Dashboards', 'Internal tools', 'Data extraction'],
    },
    {
      id: 'shell',
      title: 'Shell Tool',
      description: 'Wrap CLI programs, scripts, or APIs into reusable automations.',
      icon: Terminal,
      gradient: 'from-green-600 via-emerald-500 to-teal-500',
      shadow: 'shadow-[0_0_45px_rgba(16,185,129,0.45)] hover:shadow-[0_0_70px_rgba(16,185,129,0.75)]',
      accent: 'text-emerald-300',
      examples: ['API calls', 'Data pipelines', 'File operations', 'CRON jobs'],
    },
    {
      id: 'app',
      title: 'App Tool',
      description: 'Automate native desktop applications across macOS.',
      icon: Smartphone,
      gradient: 'from-violet-600 via-purple-500 to-indigo-500',
      shadow: 'shadow-[0_0_45px_rgba(139,92,246,0.45)] hover:shadow-[0_0_70px_rgba(139,92,246,0.75)]',
      accent: 'text-violet-300',
      examples: ['Mail triage', 'Calendar updates', 'Messaging', 'Productivity suites'],
    },
    {
      id: 'mcp',
      title: 'Integrate with MCP',
      description: 'Discover and connect Model Context Protocol servers for every agent.',
      icon: Plug,
      gradient: 'from-amber-500 via-orange-500 to-rose-500',
      shadow: 'shadow-[0_0_45px_rgba(249,115,22,0.45)] hover:shadow-[0_0_70px_rgba(249,115,22,0.75)]',
      accent: 'text-amber-200',
      examples: ['Slack MCP', 'Notion knowledge', 'Internal APIs', 'Third-party services'],
    },
  ]

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 px-4">
      <button
        type="button"
        className="absolute inset-0"
        onClick={onClose}
        aria-label="Close tool selection"
      />
      <div className="relative z-10 w-full max-w-4xl overflow-hidden rounded-3xl border border-blue-400/20 bg-slate-900/95 shadow-2xl">
        <div className="flex items-start justify-between border-b border-blue-400/10 px-6 pt-6 pb-4">
          <div>
            <h2 className="text-xl font-semibold text-white">Choose a tool type</h2>
            <p className="mt-1 text-sm text-blue-100/70">
              Start by picking the workflow you want to automate. We will open the matching builder
              so you can ship in minutes.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-blue-400/20 bg-slate-800/80 p-2 text-blue-200/80 transition hover:text-white hover:border-blue-400/40"
            aria-label="Dismiss tool selection"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 px-6 py-6 md:grid-cols-2 lg:grid-cols-4">
          {toolOptions.map(option => (
            <button
              key={option.id}
              type="button"
              onClick={() => {
                onSelect(option.id)
                onClose()
              }}
              className={`group relative flex h-full flex-col items-start rounded-2xl border border-blue-400/20 bg-gradient-to-br from-slate-800/70 to-slate-900/80 p-5 text-left transition duration-300 hover:-translate-y-1 hover:border-blue-400/40 hover:scale-[1.02] ${option.shadow}`}
            >
              <div
                className={`flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br ${option.gradient} mb-4 transition-transform duration-300 group-hover:scale-110`}
              >
                <option.icon className={`h-6 w-6 ${option.accent}`} />
              </div>
              <h3 className="text-lg font-semibold text-white transition-colors duration-300 group-hover:text-cyan-200">
                {option.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-blue-100/70">{option.description}</p>
              <div className="mt-4 text-xs font-semibold uppercase tracking-wide text-blue-100/50">
                Popular for
              </div>
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {option.examples.map(example => (
                  <li
                    key={example}
                    className="rounded-md border border-slate-600/40 bg-slate-800/50 px-2 py-1 text-xs text-blue-100/70"
                  >
                    {example}
                  </li>
                ))}
              </ul>
              <div className="pointer-events-none absolute inset-0 rounded-2xl bg-gradient-to-br from-blue-500/0 via-cyan-500/0 to-sky-500/0 transition duration-300 group-hover:from-blue-500/10 group-hover:via-cyan-500/10 group-hover:to-sky-500/10" />
            </button>
          ))}
        </div>

        <div className="border-t border-blue-400/10 px-6 py-4 text-xs text-blue-100/60">
          Shell tools are the fastest path for general automation. Browser tools handle web flows.
          App tools work with native macOS apps. MCP integrations plug existing services into every
          agent.
        </div>
      </div>
    </div>
  )
}
