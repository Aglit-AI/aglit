import { ReactNode, useMemo, useState } from 'react';

import { Sparkles, Trash2, Upload } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { GradientButton } from '../../../../components/GradientButton';

type PublishingView = 'public-chat' | 'local-agent';

interface PublishAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'primary-light' | 'secondary';
  icon?: ReactNode;
}

interface PublishOptionContent {
  title: string;
  description: string;
  actions: PublishAction[];
  helperText?: string;
}

interface PublishingTabProps {
  onOpenPublishDialog: () => void;
  onPublishLocalAgent: () => void;
  onUnpublishLocalAgent: () => void;
  localPublishLoading: boolean;
  localUnpublishLoading: boolean;
  canPublishLocal: boolean;
  isPublicChatPublished?: boolean;
  publicChatUrl?: string;
}

export function PublishingTab({
  onOpenPublishDialog,
  onPublishLocalAgent,
  onUnpublishLocalAgent,
  localPublishLoading,
  localUnpublishLoading,
  canPublishLocal,
  isPublicChatPublished = false,
  publicChatUrl = '',
}: PublishingTabProps) {
  const [activeView, setActiveView] = useState<PublishingView>('public-chat');

  const options = useMemo<Record<PublishingView, PublishOptionContent>>(
    () => ({
      'public-chat': {
        title: 'Public Chat',
        description:
          isPublicChatPublished && publicChatUrl
            ? `Your agent is published at: ${publicChatUrl}`
            : 'Publish chats online for anyone to use while your computer is online and the Aglit AI desktop app is running.',
        actions: [
          {
            label: isPublicChatPublished ? 'Configure' : 'Publish',
            onClick: onOpenPublishDialog,
            icon: <Sparkles className="h-4 w-4" />,
          },
        ],
      },
      'local-agent': {
        title: 'Local Agent',
        description:
          'Publish an agent (and its related resources) as a downloadable zip so other users can import it locally.',
        actions: [
          {
            label: localPublishLoading ? 'Publishing…' : 'Publish',
            onClick: onPublishLocalAgent,
            disabled: !canPublishLocal || localPublishLoading,
            icon: <Upload className="h-4 w-4" />,
          },
          {
            label: localUnpublishLoading ? 'Unpublishing…' : 'Unpublish',
            onClick: onUnpublishLocalAgent,
            disabled: !canPublishLocal || localUnpublishLoading,
            variant: 'secondary',
            icon: <Trash2 className="h-4 w-4" />,
          },
        ],
        helperText: canPublishLocal
          ? 'Share the generated download URL with collaborators who want to import the agent.'
          : 'Select an editable agent to enable publishing.',
      },
    }),
    [
      canPublishLocal,
      localPublishLoading,
      localUnpublishLoading,
      onOpenPublishDialog,
      onPublishLocalAgent,
      onUnpublishLocalAgent,
      isPublicChatPublished,
      publicChatUrl,
    ]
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
              <div className="flex flex-col gap-2 sm:flex-row">
                {activeOption.actions.map(action => (
                  <GradientButton
                    key={action.label}
                    variant={action.variant ?? 'primary'}
                    onClick={action.disabled ? undefined : action.onClick}
                    disabled={action.disabled}
                  >
                    {action.icon}
                    <span>{action.label}</span>
                  </GradientButton>
                ))}
              </div>
            </div>
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
}
