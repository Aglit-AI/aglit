import { useTypedTranslation } from '@/i18n';

import { CopyableCodeSnippet } from '../../../../../components/CopyableCodeSnippet';
import { TerminalPreview } from './TerminalPreview';

interface StdIoConnectorSectionProps {
  configSnippet: string;
  command: string;
  statusMessage: string;
  serverKey: string;
  onCopyCommand: () => void;
  showCommandCopy: boolean;
}

export const StdIoConnectorSection = ({
  configSnippet,
  command,
  statusMessage,
  serverKey,
  onCopyCommand,
  showCommandCopy,
}: StdIoConnectorSectionProps) => {
  const { t } = useTypedTranslation();

  return (
    <div>
      <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3 space-y-1">
        <p className="font-medium">{t('agents.connectors.stdio.addStandaloneTitle')}</p>
        <ol className="list-decimal list-inside space-y-1 ml-2">
          <li>{t('agents.connectors.stdio.steps.updateConfig')}</li>
          <li>{t('agents.connectors.stdio.steps.insertJsonEntry')}</li>
          <li>{t('agents.connectors.stdio.steps.restartClient', { serverKey })}</li>
        </ol>
      </div>

      <CopyableCodeSnippet code={configSnippet || statusMessage} />

      <div className="mt-4 space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            {t('agents.connectors.stdio.fallbackCommandLabel')}
          </p>
          {showCommandCopy && (
            <button
              onClick={onCopyCommand}
              className="ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
              title={t('agents.connectors.stdio.copyCommand')}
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
          )}
        </div>
        <TerminalPreview
          commands={[command]}
          loading={false}
          emptyMessage={t('agents.connectors.stdio.unableToGenerateCommand')}
        />
      </div>
    </div>
  );
};
