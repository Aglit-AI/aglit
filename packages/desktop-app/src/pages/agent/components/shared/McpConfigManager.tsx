import { type TranslationKey, useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { Database, Loader2, RefreshCcw, RotateCcw, ShieldOff } from 'lucide-react';

import { typedApi } from '../../../../api/desktop-api';
import { useToast } from '../../../../hooks/useToast';
import { BackupRestoreButton } from './BackupRestoreButton';

interface McpBackupEntry {
  filename: string;
  timestamp: string;
  size: number;
}

type McpProvider = 'claude-desktop' | 'claude-cli' | 'codex-cli';

interface McpConfigManagerProps {
  provider: McpProvider;
  className?: string;
  showRestoreUpload?: boolean;
}

// Translation keys for each provider
const PROVIDER_KEYS: Record<McpProvider, { nameKey: TranslationKey; descKey: TranslationKey }> = {
  'claude-desktop': {
    nameKey: 'common.mcp.claudeDesktopName',
    descKey: 'common.mcp.claudeDesktopDesc',
  },
  'claude-cli': {
    nameKey: 'common.mcp.claudeCliName',
    descKey: 'common.mcp.claudeCliDesc',
  },
  'codex-cli': {
    nameKey: 'common.mcp.codexCliName',
    descKey: 'common.mcp.codexCliDesc',
  },
};

export function McpConfigManager({
  provider,
  className = '',
  showRestoreUpload = true,
}: McpConfigManagerProps) {
  const { t } = useTypedTranslation();
  const { info } = useToast();
  const [backups, setBackups] = useState<McpBackupEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const providerKeys = PROVIDER_KEYS[provider];

  const fetchBackups = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await typedApi.get('/system/backups/{provider}', {
        params: { provider },
      });

      if (response.success) {
        setBackups((response.backups || []) as unknown as McpBackupEntry[]);
      } else {
        setError(t('common.mcp.failedToLoadBackups'));
      }
    } catch (err) {
      console.error('❌ Failed to load MCP backups:', err);
      setError(t('common.mcp.unableToLoadBackups'));
    } finally {
      setLoading(false);
    }
  }, [provider, t]);

  useEffect(() => {
    fetchBackups();
  }, [fetchBackups]);

  const handleRestore = useCallback(
    async (filename: string) => {
      if (!window.confirm(t('common.mcp.confirmRestore', { filename }))) {
        return;
      }

      setRestoring(filename);
      try {
        const response = await typedApi.post(
          '/system/backups/{provider}/restore',
          { backupName: filename },
          { params: { provider } }
        );

        if (response.success) {
          info(response.message || t('common.mcp.backupRestored'), 4000);
          await fetchBackups();
        } else {
          alert(t('common.mcp.failedToRestore'));
        }
      } catch (err) {
        console.error('❌ Failed to restore MCP backup:', err);
        alert(t('common.mcp.failedToRestore'));
      } finally {
        setRestoring(null);
      }
    },
    [fetchBackups, info, provider, t]
  );

  const handleRemoveAglitServers = useCallback(async () => {
    if (!window.confirm(t('common.mcp.confirmRemoveServers'))) {
      return;
    }

    setRemoving(true);
    try {
      const response = await typedApi.delete('/system/mcp/{provider}/aglit', {
        params: { provider },
      });

      if (response.success) {
        const removedCount =
          response.removed ?? Math.max(response.removedByCli ?? 0, response.removedByFileEdit ?? 0);
        info(
          removedCount > 0
            ? t('common.mcp.removedServers', { count: removedCount })
            : t('common.mcp.noServersFound'),
          4000
        );
        await fetchBackups();
      } else {
        alert(response.error || t('common.mcp.failedToRemove'));
      }
    } catch (err) {
      console.error('❌ Failed to remove Aglit-managed servers:', err);
      alert(t('common.mcp.failedToRemove'));
    } finally {
      setRemoving(false);
    }
  }, [fetchBackups, info, provider, t]);

  const formattedBackups = useMemo(() => {
    return backups.map(entry => ({
      ...entry,
      formattedDate: new Date(entry.timestamp).toLocaleString(),
      sizeLabel: `${Math.round(entry.size / 1024)} KB`,
    }));
  }, [backups]);

  return (
    <div
      className={`p-4 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-4 ${className}`}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-sky-400" />
            <h4 className="text-sm font-semibold text-blue-100">{t(providerKeys.nameKey)}</h4>
          </div>
          <p className="mt-1 text-xs text-blue-200/70">{t(providerKeys.descKey)}</p>
        </div>
        <button
          onClick={fetchBackups}
          disabled={loading}
          className="flex items-center gap-1 px-2 py-1 text-xs text-blue-200 border border-blue-400/40 rounded hover:bg-blue-500/10 disabled:opacity-50"
          title={t('common.mcp.refreshBackups')}
        >
          {loading ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <RefreshCcw className="w-3 h-3" />
          )}
          {t('common.action.refresh')}
        </button>
      </div>

      {showRestoreUpload && <BackupRestoreButton provider={provider} />}
      <div className="space-y-3">
        <div className="flex items-center justify-between text-xs text-blue-200/70">
          <span>{t('common.mcp.storedVersions')}</span>
          <span>{t('common.mcp.totalCount', { count: formattedBackups.length })}</span>
        </div>

        {error && (
          <div className="text-xs text-red-300 bg-red-900/20 border border-red-600/40 rounded px-3 py-2">
            {error}
          </div>
        )}

        {formattedBackups.length === 0 && !loading && !error && (
          <div className="text-xs text-blue-200/60 bg-slate-800/40 border border-blue-400/20 rounded px-3 py-2">
            {t('common.mcp.noBackups')}
          </div>
        )}

        {formattedBackups.length > 0 && (
          <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
            {formattedBackups.map(entry => (
              <div
                key={entry.filename}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded border border-blue-400/20 bg-slate-900/40"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-blue-100 truncate" title={entry.filename}>
                    {entry.filename}
                  </p>
                  <p className="text-[11px] text-blue-200/60">
                    {entry.formattedDate} • {entry.sizeLabel}
                  </p>
                </div>
                <button
                  onClick={() => handleRestore(entry.filename)}
                  disabled={restoring === entry.filename}
                  className="flex items-center gap-1 px-2 py-1 text-[11px] text-blue-100 border border-blue-400/40 rounded hover:bg-blue-500/10 disabled:opacity-50"
                >
                  {restoring === entry.filename ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3 h-3" />
                  )}
                  {t('common.mcp.restore')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 pt-2 border-t border-blue-400/20">
        <p className="text-[11px] text-blue-200/60">{t('common.mcp.removeEntriesHint')}</p>
        <button
          onClick={handleRemoveAglitServers}
          disabled={removing}
          className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded border border-red-400/40 text-red-200 hover:bg-red-500/10 disabled:opacity-50"
        >
          {removing ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <ShieldOff className="w-3 h-3" />
          )}
          {t('common.mcp.removeAglitMcp')}
        </button>
      </div>
    </div>
  );
}
