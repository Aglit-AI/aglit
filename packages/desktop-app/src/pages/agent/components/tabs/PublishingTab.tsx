import type { ChatUIMode } from '@/components/chat/dialog/types';
import { useTypedTranslation } from '@/i18n';

import { ReactNode, useState } from 'react';

import { Check, Copy, ExternalLink, KeyRound, Sparkles, Trash2, Upload } from 'lucide-react';

import { GradientButton } from '../../../../components/GradientButton';
import type { Agent } from '../../../../stores/agentStore';
import { ApiKeysPanel } from '../shared/ApiKeysPanel';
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
  actions?: PublishAction[];
  helperText?: string;
  content?: React.ReactNode;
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
  // Local publish state with URLs and public agent ID
  localPublishState?: { shareUrl?: string; pageUrl?: string; publicAgentId?: string } | null;
  // Connectors props
  agent?: Agent | null;
  onLaunchAgent?: (
    agentId: string,
    message?: string,
    mode?: ChatUIMode,
    windowed?: boolean
  ) => void;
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
  onCopyPublicChatUrl,
  onOpenPublicChatUrl,
  copiedPublicChatUrl,
  localPublishState,
  agent,
  onLaunchAgent,
}: PublishingTabProps) {
  const { t } = useTypedTranslation();
  const [copiedShareUrl, setCopiedShareUrl] = useState(false);

  const isLocalPublished = Boolean(localPublishState?.shareUrl);
  const localShareUrl = localPublishState?.shareUrl || '';

  const handleCopyShareUrl = () => {
    if (localShareUrl) {
      navigator.clipboard.writeText(localShareUrl);
      setCopiedShareUrl(true);
      setTimeout(() => setCopiedShareUrl(false), 2000);
    }
  };

  const handleOpenShareUrl = () => {
    if (localShareUrl) {
      window.open(localShareUrl, '_blank');
    }
  };

  const handleCopyPublicLink = () => {
    onCopyPublicChatUrl();
  };

  const handleOpenPublicLink = () => {
    if (!publicChatUrl) return;
    onOpenPublicChatUrl();
  };

  const publicChatOption: PublishOptionContent = {
    title: t('agents.publishing.publicChatTitle'),
    description:
      isPublicChatPublished && publicChatUrl
        ? t('agents.publishing.publicChatPublishedDescription', { url: publicChatUrl })
        : t('agents.publishing.publicChatUnpublishedDescription'),
    actions:
      isPublicChatPublished && publicChatUrl
        ? [
            {
              label: t('agents.publishing.openPublicChat'),
              onClick: onOpenPublicChatUrl,
              icon: <ExternalLink className="h-4 w-4" />,
              variant: 'primary',
            },
            {
              label: t('common.action.configure'),
              onClick: onOpenPublishDialog,
              icon: <Sparkles className="h-4 w-4" />,
              variant: 'secondary',
            },
          ]
        : [
            {
              label: t('common.publish.publish'),
              onClick: onOpenPublishDialog,
              icon: <Sparkles className="h-4 w-4" />,
              variant: 'primary',
            },
          ],
    content:
      isPublicChatPublished && publicChatUrl ? (
        <div className="space-y-4">
          <RemoteChatLinkCard
            url={publicChatUrl}
            isReady={isPublicChatPublished}
            copied={copiedPublicChatUrl}
            onCopy={handleCopyPublicLink}
            onOpen={handleOpenPublicLink}
            showOpenButton={false}
          />
        </div>
      ) : null,
  };

  const sharableAgentOption: PublishOptionContent = {
    title: t('agents.publishing.shareableAgentTitle'),
    description: isLocalPublished
      ? t('agents.publishing.shareableAgentPublishedDescription')
      : t('agents.publishing.shareableAgentUnpublishedDescription'),
    actions: isLocalPublished
      ? [
          {
            label: localUnpublishLoading
              ? t('agents.publishing.unpublishing')
              : t('common.publish.unpublish'),
            onClick: onUnpublishLocalAgent,
            disabled: localUnpublishLoading,
            icon: <Trash2 className="h-4 w-4" />,
            variant: 'secondary',
          },
        ]
      : [
          {
            label: localPublishLoading
              ? t('common.publish.publishing')
              : t('common.publish.publish'),
            onClick: onPublishLocalAgent,
            disabled: !canPublishLocal || localPublishLoading,
            icon: <Upload className="h-4 w-4" />,
          },
        ],
    content: isLocalPublished ? (
      <div className="mt-3 rounded-lg border border-slate-200/60 bg-slate-50/50 p-3 dark:border-slate-700/60 dark:bg-slate-800/50 space-y-2">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
          {t('common.publish.remoteChatLink')}
        </p>
        <div
          className="break-all text-xs font-mono text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700/60 rounded px-2 py-1.5 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
          onClick={handleCopyShareUrl}
          title={t('common.publish.clickToCopy', { url: localShareUrl })}
        >
          {localShareUrl}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleCopyShareUrl}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/60 hover:bg-slate-200 dark:hover:bg-slate-700/70 transition-colors"
            title={t('common.publish.copyUrl')}
          >
            {copiedShareUrl ? (
              <Check className="h-2.5 w-2.5 text-green-500" />
            ) : (
              <Copy className="h-2.5 w-2.5" />
            )}
            {copiedShareUrl ? t('common.publish.copied') : t('common.publish.copyUrl')}
          </button>
          <button
            onClick={handleOpenShareUrl}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/60 hover:bg-slate-200 dark:hover:bg-slate-700/70 transition-colors"
            title={t('agents.publishing.openInBrowser')}
          >
            <ExternalLink className="h-2.5 w-2.5" />
            {t('common.publish.open')}
          </button>
        </div>
      </div>
    ) : null,
    helperText: isLocalPublished
      ? undefined
      : canPublishLocal
        ? t('agents.publishing.shareDownloadHelper')
        : t('agents.publishing.selectEditableHelper'),
  };

  const apiKeysOption: PublishOptionContent = {
    title: t('agents.publishing.apiKeysTitle'),
    description: t('agents.publishing.apiKeysDescription'),
    actions: [],
    content: agent ? (
      <div className="space-y-3 rounded-xl border border-slate-200/70 bg-white/70 p-4 text-slate-900 shadow-sm dark:border-slate-700/60 dark:bg-slate-900/60 dark:text-slate-100">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-amber-400" />
            <h4 className="text-sm font-semibold">{t('agents.publishing.agentApiKeys')}</h4>
          </div>
          <span className="text-[11px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {t('agents.publishing.remoteAccess')}
          </span>
        </div>
        <ApiKeysPanel agent={agent} />
      </div>
    ) : (
      <p className="text-sm text-slate-600 dark:text-slate-300">
        {t('agents.publishing.selectAgentForApiKeys')}
      </p>
    ),
  };

  const renderOptionCard = (option: PublishOptionContent) => (
    <div className="flex h-full flex-col rounded-2xl border border-slate-200/60 bg-white/70 p-5 text-sm shadow-sm dark:border-slate-700/60 dark:bg-slate-900/60">
      <div className="flex-1">
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">{option.title}</h3>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{option.description}</p>
        {option.content ? <div className="mt-4">{option.content}</div> : null}
      </div>

      {(option.helperText || (option.actions ?? []).length > 0) && (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
          {option.helperText ? (
            <span className="text-xs text-slate-500 dark:text-slate-400">{option.helperText}</span>
          ) : null}
          <div className="flex flex-col gap-2 sm:flex-row">
            {(option.actions ?? []).map(action => (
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
      )}
    </div>
  );

  return (
    <div className="space-y-6 py-8">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {renderOptionCard(publicChatOption)}
        {renderOptionCard(sharableAgentOption)}
        {renderOptionCard(apiKeysOption)}
      </div>

      {agent && onLaunchAgent && <ConnectorsTab item={agent} onLaunchAgent={onLaunchAgent} />}
    </div>
  );
}
