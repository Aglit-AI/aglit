import { useTypedTranslation } from '@/i18n';

import { Sparkles } from 'lucide-react';

import { GradientButton } from '../../../../../components/GradientButton';
import { TerminalPreview } from './TerminalPreview';

interface CliConnectorSectionProps {
  displayCommands: string[];
  loading: boolean;
  onCopyCommands: () => void;
  onLaunch: () => void;
  status: 'idle' | 'configuring' | 'success' | 'error';
  launchDisabled: boolean;
  emptyMessage: string;
  requiresMcpPublish?: boolean;
  isMcpPublished?: boolean;
  onPublishMcp?: () => void;
  publishingMcp?: boolean;
}

export const CliConnectorSection = ({
  displayCommands,
  loading,
  onCopyCommands,
  onLaunch,
  status,
  launchDisabled,
  emptyMessage,
  requiresMcpPublish = false,
  isMcpPublished = true,
  onPublishMcp,
  publishingMcp = false,
}: CliConnectorSectionProps) => {
  const { t } = useTypedTranslation();
  const statusLabel =
    status === 'configuring'
      ? t('agents.connectors.cli.status.enabling')
      : status === 'success'
        ? t('agents.connectors.cli.status.enabled')
        : status === 'error'
          ? t('common.action.tryAgain')
          : t('agents.connectors.cli.status.enableMcpServer');

  return (
    <div>
      <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3 space-y-2">
        <p className="font-medium">{t('agents.connectors.common.setupInstructions')}</p>
        <ol className="list-decimal list-inside space-y-1 ml-2">
          {requiresMcpPublish && (
            <li className={isMcpPublished ? 'text-green-500' : ''}>
              {isMcpPublished ? (
                t('agents.connectors.cli.mcpUrlPublished')
              ) : (
                <span>
                  {t('agents.connectors.cli.publishMcpUrlFirst')}{' '}
                  <button
                    onClick={onPublishMcp}
                    disabled={publishingMcp}
                    className="text-blue-400 hover:text-blue-300 underline"
                  >
                    {publishingMcp
                      ? t('agents.connectors.common.publishing')
                      : t('agents.connectors.common.publishNow')}
                  </button>
                </span>
              )}
            </li>
          )}
          <li>{t('agents.connectors.cli.steps.reviewCommands')}</li>
          <li>{t('agents.connectors.cli.steps.clickLaunch')}</li>
          <li>{t('agents.connectors.cli.steps.copyAndPaste')}</li>
        </ol>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
            {t('agents.connectors.cli.commandsWeRun')}
          </span>
          <button
            onClick={onCopyCommands}
            className={`ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200 ${displayCommands.length ? '' : 'cursor-not-allowed opacity-50'}`}
            title={t('agents.connectors.cli.copyCommands')}
            disabled={!displayCommands.length}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
              />
            </svg>
          </button>
        </div>
        <TerminalPreview commands={displayCommands} loading={loading} emptyMessage={emptyMessage} />
      </div>

      <div className="flex justify-end mt-4">
        <GradientButton
          variant="primary"
          onClick={onLaunch}
          disabled={launchDisabled || status === 'configuring'}
        >
          <Sparkles className="h-4 w-4" />
          <span>{statusLabel}</span>
        </GradientButton>
      </div>
    </div>
  );
};
