import { useTypedTranslation } from '@/i18n';

import { Sparkles } from 'lucide-react';

import { GradientButton } from '../../../../../components/GradientButton';
import { MCPEndpointSection } from '../../shared/MCPEndpointSection';

interface RemoteConnectorSectionProps {
  variant: 'claude-web' | 'chatgpt' | 'mcp';
  remoteMcpEnabled: boolean;
  remoteEndpointUrl: string;
  agentId: string;
  subscription: { tier?: string | null };
  isLoadingSubscription: boolean;
  copyToClipboard: (value: string) => void;
  truncateUrl: (value: string, maxLength?: number) => string;
  theme: string;
  onPublish: () => void;
  onDisable: () => void;
  domainStatus: string;
}

export const RemoteConnectorSection = ({
  variant,
  remoteMcpEnabled,
  remoteEndpointUrl,
  agentId,
  subscription,
  isLoadingSubscription,
  copyToClipboard,
  truncateUrl,
  theme,
  onPublish,
  onDisable,
  domainStatus,
}: RemoteConnectorSectionProps) => {
  const { t } = useTypedTranslation();
  const normalizedSubscription = { tier: subscription?.tier ?? 'free' };
  const renderInstructions = () => {
    if (variant === 'claude-web') {
      return (
        <div className="text-xs text-neutral-600 dark:text-neutral-400">
          <p className="mb-2 font-medium">{t('agents.connectors.common.setupInstructions')}</p>
          <ol className="list-decimal list-inside space-y-1 ml-2">
            <li>
              {t('agents.connectors.remote.anthropic.goTo')}{' '}
              <a
                href="https://claude.ai/settings/connectors"
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 underline"
              >
                claude.ai/settings/connectors
              </a>
            </li>
            <li>{t('agents.connectors.remote.anthropic.addCustomConnector')}</li>
            <li>{t('agents.connectors.remote.anthropic.enterMcpEndpoint')}</li>
            <br />
            <i>{t('agents.connectors.remote.anthropic.note')}</i>
          </ol>
        </div>
      );
    }

    if (variant === 'chatgpt') {
      return (
        <div className="text-xs text-neutral-600 dark:text-neutral-400">
          <p className="mb-2 font-medium">{t('agents.connectors.common.setupInstructions')}</p>
          <ol className="list-decimal list-inside space-y-1 ml-2">
            <li>{t('agents.connectors.remote.chatgpt.steps.openChatgpt')}</li>
            <li>{t('agents.connectors.remote.chatgpt.steps.openActions')}</li>
            <li>{t('agents.connectors.remote.chatgpt.steps.useEndpoint')}</li>
            <br />
            <i>{t('agents.connectors.remote.chatgpt.tip')}</i>
          </ol>
          <div className="mt-4 space-y-3">
            <img
              src="/openai-connector.png"
              alt={t('agents.connectors.remote.chatgpt.images.connectorsAlt')}
              className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
            />
            <img
              src="/openai-dev-mode.png"
              alt={t('agents.connectors.remote.chatgpt.images.devModeAlt')}
              className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
            />
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-3 text-xs text-neutral-600 dark:text-neutral-400">
        <div>
          <p className="mb-2 font-medium">{t('agents.connectors.common.setupInstructions')}</p>
          <ol className="list-decimal list-inside space-y-1 ml-2">
            <li>{t('agents.connectors.remote.generic.steps.copyEndpoint')}</li>
            <li>{t('agents.connectors.remote.generic.steps.addServer')}</li>
            <li>{t('agents.connectors.remote.generic.steps.useEndpointAndKey')}</li>
          </ol>
        </div>
      </div>
    );
  };

  // For the MCP card (variant='mcp'), show publish/unpublish flow
  // For connectors (claude-web, chatgpt), always show instructions
  const isMcpCard = variant === 'mcp';

  if (isMcpCard) {
    return (
      <div>
        {remoteMcpEnabled ? (
          <div className="space-y-3">
            <MCPEndpointSection
              displayUrl={remoteEndpointUrl}
              agentId={agentId}
              subscription={normalizedSubscription}
              copyToClipboard={copyToClipboard}
              truncateUrl={truncateUrl}
              variant="openai"
              isLoadingSubscription={isLoadingSubscription}
            />

            {renderInstructions()}

            <div className="flex justify-end pt-4">
              <button
                onClick={onDisable}
                className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/50 transition-colors duration-300 text-sm"
              >
                {t('common.publish.unpublish')}
              </button>
            </div>
          </div>
        ) : (
          <div>
            <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
              {t('agents.connectors.remote.publishDescription')}
            </p>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-4">
              {t('agents.connectors.remote.publishHint')}
            </p>
            <div className="flex justify-end">
              <GradientButton
                variant="primary"
                onClick={onPublish}
                disabled={domainStatus === 'running'}
              >
                <Sparkles className="h-4 w-4" />
                <span>
                  {domainStatus === 'running'
                    ? t('agents.connectors.common.publishing')
                    : t('common.publish.publish')}
                </span>
              </GradientButton>
            </div>
          </div>
        )}
      </div>
    );
  }

  // For connectors (claude-web, chatgpt), always show instructions with endpoint
  return (
    <div className="space-y-3">
      <MCPEndpointSection
        displayUrl={remoteEndpointUrl}
        agentId={agentId}
        subscription={normalizedSubscription}
        copyToClipboard={copyToClipboard}
        truncateUrl={truncateUrl}
        variant={variant === 'claude-web' ? 'anthropic' : 'openai'}
        isLoadingSubscription={isLoadingSubscription}
      />

      {renderInstructions()}

      {variant === 'claude-web' && (
        <div className="mt-4">
          <img
            src={`/anthropic-remote-guide-${theme}.png`}
            alt={t('agents.connectors.remote.anthropic.guideImageAlt')}
            className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
          />
        </div>
      )}
    </div>
  );
};
