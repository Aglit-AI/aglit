import { useMemo, useState } from 'react';

import { Sparkles, Upload } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { GradientButton } from '../../../../components/GradientButton';

type PublishingView = 'public-chat' | 'local-agent';

interface PublishOptionContent {
  title: string;
  description: string;
  button: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
  };
  helperText?: string;
}

interface PublishingTabProps {
  onOpenPublishDialog: () => void;
}

export function PublishingTab({ onOpenPublishDialog }: PublishingTabProps) {
  const [activeView, setActiveView] = useState<PublishingView>('public-chat');

  const options = useMemo<Record<PublishingView, PublishOptionContent>>(
    () => ({
      'public-chat': {
        title: 'Public Chat',
        description:
          'Publish chats online for anyone to use while your computer is online and the Aglit AI desktop app is running.',
        button: {
          label: 'Publish',
          onClick: onOpenPublishDialog,
        },
      },
      'local-agent': {
        title: 'Local Agent',
        description:
          'You can publish an agent, its containers, its browser config, and its tools for anyone to download and import locally.',
        button: {
          label: 'Publish',
          onClick: () => {},
          disabled: true,
        },
        helperText: 'Coming soon.',
      },
    }),
    [onOpenPublishDialog]
  );

  const activeOption = options[activeView];

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Publishing"
        description="Share your agent publicly via remote chat or publish for local imports."
      >
        <div className="space-y-6">
          <div className="overflow-x-auto">
            <div className="flex min-w-max gap-2">
              {(
                [
                  { id: 'public-chat', label: 'Public Chat' },
                  { id: 'local-agent', label: 'Local Agent' },
                ] as Array<{ id: PublishingView; label: string }>
              ).map(option => (
                <button
                  key={option.id}
                  onClick={() => setActiveView(option.id)}
                  className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                    activeView === option.id
                      ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-600'
                  }`}
                >
                  {option.id === 'public-chat' ? (
                    <Sparkles className="h-4 w-4" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-4 rounded-2xl border border-slate-200/60 bg-white/70 p-5 text-sm shadow-sm dark:border-slate-700/60 dark:bg-slate-900/60">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                {activeOption.title}
              </h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                {activeOption.description}
              </p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
              {activeOption.helperText ? (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {activeOption.helperText}
                </span>
              ) : null}
              <GradientButton
                variant="primary"
                onClick={activeOption.button.onClick}
                disabled={activeOption.button.disabled}
              >
                <Sparkles className="h-4 w-4" />
                <span>{activeOption.button.label}</span>
              </GradientButton>
            </div>
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
}
