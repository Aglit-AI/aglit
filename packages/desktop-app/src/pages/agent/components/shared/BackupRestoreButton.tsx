import { useCallback, useState } from 'react';

import { History, Upload } from 'lucide-react';

import api from '../../../../api/api-client';

interface BackupRestoreButtonProps {
  provider: 'claude-desktop' | 'claude-cli' | 'codex-cli';
}

export function BackupRestoreButton({ provider }: BackupRestoreButtonProps) {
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
          ? 'Claude Desktop'
          : provider === 'claude-cli'
            ? 'Claude CLI'
            : 'OpenAI Code';

      // Confirm restoration
      if (
        !window.confirm(
          `Restore configuration from "${file.name}"?\n\n` +
            `This will:\n` +
            `• Backup your current ${providerLabel} config\n` +
            `• Replace it with the selected backup\n\n` +
            `Are you sure you want to continue?`
        )
      ) {
        return;
      }

      try {
        setRestoring(true);

        // Read file content
        const fileContent = await file.text();
        const backupConfig = JSON.parse(fileContent);

        // Call restore API with the backup content
        const response = await api.call<{ success: boolean; message: string; error?: string }>({
          method: 'POST',
          path: '/system/backups/:provider/restore-from-content',
          params: { provider },
          body: { backupConfig, filename: file.name },
        });

        if (response.success) {
          alert('✅ ' + response.message);
        } else {
          alert('❌ Failed to restore backup: ' + (response.error || 'Unknown error'));
        }
      } catch (error) {
        console.error('Failed to restore backup:', error);
        if (error instanceof SyntaxError) {
          alert('❌ Invalid backup file: Not a valid JSON file');
        } else {
          alert('❌ Failed to restore backup');
        }
      } finally {
        setRestoring(false);
      }
    };

    input.click();
  }, [provider]);

  return (
    <button
      onClick={handleRestoreFromFile}
      disabled={restoring}
      className={`flex items-center gap-2 px-3 py-2 text-sm font-medium rounded-lg transition-colors ${
        !restoring
          ? 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700'
          : 'text-neutral-400 dark:text-neutral-600 cursor-not-allowed'
      }`}
      title="Restore configuration from backup file"
    >
      {restoring ? <History className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
      <span>{restoring ? 'Restoring...' : 'Restore Backup'}</span>
    </button>
  );
}
