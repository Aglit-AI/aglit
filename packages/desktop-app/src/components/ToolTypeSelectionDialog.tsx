import { Dialog } from './Dialog';
import { Code, Earth, Plug, Smartphone, Terminal } from 'lucide-react';

interface ToolTypeSelectionDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectType: (type: 'shell' | 'browser' | 'app' | 'mcp') => void;
}

export function ToolTypeSelectionDialog({
  isOpen,
  onClose,
  onSelectType,
}: ToolTypeSelectionDialogProps) {
  const toolTypes = [
    {
      id: 'shell' as const,
      title: 'Shell-Based Tool',
      description: 'Create tools using shell scripts, Python, Node.js, or any command-line program',
      icon: Terminal,
      gradient: 'from-green-600 via-emerald-500 to-teal-500',
      shadow: 'shadow-[0_0_40px_rgba(16,185,129,0.4)] hover:shadow-[0_0_60px_rgba(16,185,129,0.8)]',
      iconColor: 'text-emerald-300',
      examples: ['API integrations', 'Data processing', 'File operations', 'System commands'],
    },
    {
      id: 'browser' as const,
      title: 'Browser-Based Tool',
      description: 'Record and automate browser interactions to create tools that interact with web applications',
      icon: Earth,
      gradient: 'from-blue-600 via-blue-500 to-sky-500',
      shadow: 'shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)]',
      iconColor: 'text-blue-300',
      examples: ['Web scraping', 'Form automation', 'UI testing', 'Data extraction'],
    },
    {
      id: 'app' as const,
      title: 'App-Based Tool',
      description: 'Create tools that interact with native desktop applications like Mail, Calendar, or Messages',
      icon: Smartphone,
      gradient: 'from-purple-600 via-violet-500 to-indigo-500',
      shadow: 'shadow-[0_0_40px_rgba(139,92,246,0.4)] hover:shadow-[0_0_60px_rgba(139,92,246,0.8)]',
      iconColor: 'text-violet-300',
      examples: ['Email automation', 'Calendar management', 'Messaging', 'Notifications'],
    },
    {
      id: 'mcp' as const,
      title: 'Integrate with MCP',
      description: 'Connect Model Context Protocol servers so every agent can use their tools safely',
      icon: Plug,
      gradient: 'from-amber-500 via-orange-500 to-rose-500',
      shadow: 'shadow-[0_0_40px_rgba(249,115,22,0.4)] hover:shadow-[0_0_60px_rgba(249,115,22,0.75)]',
      iconColor: 'text-amber-200',
      examples: ['Slack MCP', 'Notion knowledge base', 'Internal APIs', 'Third-party services'],
    },
  ];

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Choose Tool Type"
      maxWidth="3xl"
      showCloseButton={true}
    >
      <div className="space-y-4">
        <p className="text-sm text-blue-100/80 leading-relaxed">
          Select the type of tool you want to create. Each type offers different capabilities and
          integration options.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
          {toolTypes.map(type => (
            <button
              key={type.id}
              type="button"
              onClick={() => {
                onSelectType(type.id);
                onClose();
              }}
              className={`group relative flex flex-col items-start text-left p-6 rounded-xl bg-gradient-to-br from-slate-800/80 to-slate-900/80 border border-blue-400/20 hover:border-blue-400/40 transition-all duration-300 hover:-translate-y-1 ${type.shadow} hover:scale-105`}
            >
              {/* Icon */}
              <div
                className={`flex h-12 w-12 items-center justify-center rounded-lg bg-gradient-to-br ${type.gradient} mb-4 group-hover:scale-110 transition-transform duration-300`}
              >
                <type.icon className={`h-6 w-6 ${type.iconColor}`} />
              </div>

              {/* Title */}
              <h3 className="text-lg font-bold text-white mb-2 group-hover:text-cyan-300 transition-colors duration-300">
                {type.title}
              </h3>

              {/* Description */}
              <p className="text-sm text-blue-100/70 leading-relaxed mb-4">
                {type.description}
              </p>

              {/* Examples */}
              <div className="mt-auto w-full">
                <div className="text-xs text-blue-100/50 mb-2 font-semibold uppercase tracking-wider">
                  Examples:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {type.examples.map((example, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center px-2 py-1 rounded-md bg-slate-700/50 text-xs text-blue-100/70 border border-slate-600/50"
                    >
                      {example}
                    </span>
                  ))}
                </div>
              </div>

              {/* Hover indicator */}
              <div className="absolute inset-0 rounded-xl bg-gradient-to-br from-blue-500/0 via-cyan-500/0 to-sky-500/0 group-hover:from-blue-500/10 group-hover:via-cyan-500/10 group-hover:to-sky-500/10 transition-all duration-300 pointer-events-none" />
            </button>
          ))}
        </div>

        <div className="pt-4 border-t border-blue-400/20">
          <div className="flex items-start gap-2 text-xs text-blue-100/60">
            <Code className="h-4 w-4 flex-shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <span className="font-semibold text-blue-100/80">Not sure which to choose?</span>{' '}
              Shell-based tools are most versatile for general automation. Browser-based tools are
              best for web interactions. App-based tools work with native macOS applications. Use
              MCP integrations when you want to connect existing services through the Model Context
              Protocol.
            </p>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
