import type { ComponentType } from 'react';

import { useTypedTranslation } from '../i18n';
import { Globe, Plug, Smartphone, Terminal, X } from './icons';

export type ToolBuilderType = 'browser' | 'shell' | 'app' | 'mcp';

type ToolBuilderModalProps = {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (type: ToolBuilderType) => void;
};

type ToolOption = {
  id: ToolBuilderType;
  title: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
  gradient: string;
  shadow: string;
  accent: string;
  examples: string[];
};

export function ToolBuilderModal({ isOpen, onClose, onSelect }: ToolBuilderModalProps) {
  const { t } = useTypedTranslation();

  if (!isOpen) {
    return null;
  }

  const toolOptions: ToolOption[] = [
    {
      id: 'browser',
      title: t('webApp.toolBuilder.browser.title'),
      description: t('webApp.toolBuilder.browser.description'),
      icon: Globe,
      gradient: 'from-blue-600 via-blue-500 to-sky-500',
      shadow:
        'shadow-[0_0_45px_rgba(59,130,246,0.45)] hover:shadow-[0_0_70px_rgba(59,130,246,0.75)]',
      accent: 'text-sky-300',
      examples: [
        t('webApp.toolBuilder.browser.examples.webFlows'),
        t('webApp.toolBuilder.browser.examples.dashboards'),
        t('webApp.toolBuilder.browser.examples.dataCapture'),
      ],
    },
    {
      id: 'shell',
      title: t('webApp.toolBuilder.shell.title'),
      description: t('webApp.toolBuilder.shell.description'),
      icon: Terminal,
      gradient: 'from-green-600 via-emerald-500 to-teal-500',
      shadow:
        'shadow-[0_0_45px_rgba(16,185,129,0.45)] hover:shadow-[0_0_70px_rgba(16,185,129,0.75)]',
      accent: 'text-emerald-300',
      examples: [
        t('webApp.toolBuilder.shell.examples.apis'),
        t('webApp.toolBuilder.shell.examples.scripts'),
        t('webApp.toolBuilder.shell.examples.automation'),
      ],
    },
    {
      id: 'app',
      title: t('webApp.toolBuilder.app.title'),
      description: t('webApp.toolBuilder.app.description'),
      icon: Smartphone,
      gradient: 'from-violet-600 via-purple-500 to-indigo-500',
      shadow:
        'shadow-[0_0_45px_rgba(139,92,246,0.45)] hover:shadow-[0_0_70px_rgba(139,92,246,0.75)]',
      accent: 'text-violet-300',
      examples: [
        t('webApp.toolBuilder.app.examples.mail'),
        t('webApp.toolBuilder.app.examples.calendar'),
        t('webApp.toolBuilder.app.examples.messaging'),
      ],
    },
    {
      id: 'mcp',
      title: t('webApp.toolBuilder.mcp.title'),
      description: t('webApp.toolBuilder.mcp.description'),
      icon: Plug,
      gradient: 'from-amber-500 via-orange-500 to-rose-500',
      shadow:
        'shadow-[0_0_45px_rgba(249,115,22,0.45)] hover:shadow-[0_0_70px_rgba(249,115,22,0.75)]',
      accent: 'text-amber-200',
      examples: [
        t('webApp.toolBuilder.mcp.examples.slack'),
        t('webApp.toolBuilder.mcp.examples.notion'),
        t('webApp.toolBuilder.mcp.examples.internalApis'),
      ],
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 px-4">
      <button
        type="button"
        className="absolute inset-0"
        onClick={onClose}
        aria-label={t('dialogs.closeDialog')}
      />
      <div className="relative z-10 w-full max-w-5xl overflow-hidden rounded-3xl border border-blue-400/20 bg-slate-900/95 shadow-2xl">
        <div className="flex items-start justify-between border-b border-blue-400/10 px-6 pt-6 pb-4">
          <div>
            <h2 className="text-xl font-semibold text-white">{t('webApp.chooseToolType')}</h2>
            <p className="mt-1 text-sm text-blue-100/70">{t('webApp.toolBuilder.subtitle')}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-blue-400/20 bg-slate-800/80 p-2 text-blue-200/80 transition hover:text-white hover:border-blue-400/40"
            aria-label={t('dialogs.closeDialog')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 px-6 py-6 md:grid-cols-2 lg:grid-cols-2">
          {toolOptions.map(option => (
            <button
              key={option.id}
              type="button"
              onClick={() => {
                onSelect(option.id);
                onClose();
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
                {t('webApp.toolBuilder.popularFor')}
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
          {t('webApp.toolBuilder.footer')}
        </div>
      </div>
    </div>
  );
}
