import { useCallback, useState } from 'react';

import { History, Upload } from 'lucide-react';

import { rawApiCall } from '../../../../api/desktop-api';
import { useTypedTranslation } from '../../../../i18n';

interface BackupRestoreButtonProps {
  provider: 'claude-desktop' | 'claude-cli' | 'codex-cli';
}

export function BackupRestoreButton({ provider }: BackupRestoreButtonProps) {
  const { t } = useTypedTranslation();
  const [restoring, setRestoring] = useState(false);

  const handleRestoreFromFile = useCallback(async () => {
    // Open file picker dialog
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';

    input.onchange = async e => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;

      const providerLabel =
        provider === 'claude-desktop'
          ? t('agents.backupRestore.providers.claudeDesktop')
          : provider === 'claude-cli'
            ? t('agents.backupRestore.providers.claudeCli')
            : t('agents.backupRestore.providers.openaiCode');

      // Confirm restoration
      if (
        !window.confirm(
          t('agents.backupRestore.confirmMessage', {
            filename: file.name,
            providerLabel,
          })
        )
      ) {
        return;
      }

      try {
        setRestoring(true);

        // Read file content
        const fileContent = await file.text();
        const backupConfig = JSON.parse(fileContent);

        const response = await rawApiCall<{ success: boolean; message: string; error?: string }>({
          method: 'POST',
          path: `/system/backups/${provider}/restore-from-content`,
          body: { backupConfig, filename: file.name },
        });

        if (response.success) {
          alert(`✅ ${response.message}`);
        } else {
          alert(
            `❌ ${t('agents.backupRestore.restoreFailed', {
              error: response.error || t('agents.backupRestore.unknownError'),
            })}`
          );
        }
      } catch (error) {
        console.error('Failed to restore backup:', error);
        if (error instanceof SyntaxError) {
          alert(`❌ ${t('agents.backupRestore.invalidBackupFile')}`);
        } else {
          alert(`❌ ${t('agents.backupRestore.restoreFailedGeneric')}`);
        }
      } finally {
        setRestoring(false);
      }
    };

    input.click();
  }, [provider, t]);

  return (
    <button
      onClick={handleRestoreFromFile}
      disabled={restoring}
      className={`flex items-center gap-2 px-3 py-2 text-sm font-medium rounded-lg transition-colors ${
        !restoring
          ? 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700'
          : 'text-neutral-400 dark:text-neutral-600 cursor-not-allowed'
      }`}
      title={t('agents.backupRestore.buttonTitle')}
    >
      {restoring ? <History className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
      <span>
        {restoring
          ? t('agents.backupRestore.buttonRestoring')
          : t('agents.backupRestore.buttonRestore')}
      </span>
    </button>
  );
}
