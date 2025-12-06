import { ReactNode } from 'react';

import { AgentConfig } from '@aglit-ai/types';
import { Sparkles, Upload } from 'lucide-react';

import { GradientButton } from '../../../../components/GradientButton';
import { ApiKeyGenerator } from '../shared/ApiKeyGenerator';
import { RemoteChatLinkCard } from '../shared/RemoteChatLinkCard';
import { ConnectorsTab } from './ConnectorsTab';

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
  content?: ReactNode;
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
  onCopyPublicChatUrl: () => void;
  onOpenPublicChatUrl: () => void;
  copiedPublicChatUrl: boolean;
  agentId?: string | null;
  // Connectors props
  agent?: AgentConfig | null;
  onLaunchAgent?: (agentId: string, message?: string) => void;
}

export function PublishingTab({
  onOpenPublishDialog,
  onPublishLocalAgent,
  onUnpublishLocalAgent: _onUnpublishLocalAgent,
  localPublishLoading,
  localUnpublishLoading: _localUnpublishLoading,
  canPublishLocal,
  isPublicChatPublished = false,
  publicChatUrl = '',
  onCopyPublicChatUrl,
  onOpenPublicChatUrl,
  copiedPublicChatUrl,
  agentId,
  agent,
  onLaunchAgent,
}: PublishingTabProps) {
  const publicChatOption: PublishOptionContent = {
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
        variant: isPublicChatPublished ? 'secondary' : 'primary',
      },
    ],
    content:
      isPublicChatPublished && publicChatUrl ? (
        <RemoteChatLinkCard
          url={publicChatUrl}
          isReady={isPublicChatPublished}
          copied={copiedPublicChatUrl}
          onCopy={onCopyPublicChatUrl}
          onOpen={onOpenPublicChatUrl}
          showOpenButton={false}
          extraActions={
            agentId ? (
              <ApiKeyGenerator
                agentId={agentId}
                variant="compact"
                showFullForm={false}
                defaultKeyName={`Remote Chat Key - ${new Date().toLocaleString()}`}
              />
            ) : null
          }
        />
      ) : null,
  };

  const sharableAgentOption: PublishOptionContent = {
    title: 'Sharable Agent',
    description:
      'Publish an agent (and its related resources) as a downloadable zip so other users can import it locally.',
    actions: [
      {
        label: localPublishLoading ? 'Publishing…' : 'Publish',
        onClick: onPublishLocalAgent,
        disabled: !canPublishLocal || localPublishLoading,
        icon: <Upload className="h-4 w-4" />,
      },
    ],
    helperText: canPublishLocal
      ? 'Share the generated download URL with collaborators who want to import the agent.'
      : 'Select an editable agent to enable publishing.',
  };

  const renderOptionCard = (option: PublishOptionContent) => (
    <div className="flex h-full flex-col rounded-2xl border border-slate-200/60 bg-white/70 p-5 text-sm shadow-sm dark:border-slate-700/60 dark:bg-slate-900/60">
      <div className="flex-1">
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">{option.title}</h3>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{option.description}</p>
        {option.content ? <div className="mt-4">{option.content}</div> : null}
      </div>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
        {option.helperText ? (
          <span className="text-xs text-slate-500 dark:text-slate-400">{option.helperText}</span>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row">
          {option.actions.map(action => (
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
  );

  return (
    <div className="space-y-6 py-8">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {renderOptionCard(publicChatOption)}
        {renderOptionCard(sharableAgentOption)}
      </div>

      {agent && onLaunchAgent && <ConnectorsTab item={agent} onLaunchAgent={onLaunchAgent} />}
    </div>
  );
}
