import { useCallback, useEffect, useMemo, useState } from 'react';

import { Database, Loader2, RefreshCcw, RotateCcw, ShieldOff } from 'lucide-react';

import api from '../../../../hooks/api';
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

const PROVIDER_LABELS: Record<McpProvider, { name: string; description: string }> = {
  'claude-desktop': {
    name: 'Claude Desktop MCP Config',
    description: 'Manage backups of claude_desktop_config.json and remove Aglit-managed entries.',
  },
  'claude-cli': {
    name: 'Claude CLI MCP Config',
    description: 'Manage ~/.claude.json entries created by the desktop app.',
  },
  'codex-cli': {
    name: 'OpenAI Code MCP Config',
    description: 'Manage ~/.config/codex/config.json entries created by the desktop app.',
  },
};

export function McpConfigManager({
  provider,
  className = '',
  showRestoreUpload = true,
}: McpConfigManagerProps) {
  const { info } = useToast();
  const [backups, setBackups] = useState<McpBackupEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const providerMeta = PROVIDER_LABELS[provider];

  const fetchBackups = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await api.call<{ success: boolean; backups: McpBackupEntry[] }>({
        method: 'GET',
        path: '/system/backups/:provider',
        params: { provider },
      });

      if (response.success) {
        setBackups(response.backups || []);
      } else {
        setError('Failed to load backup history.');
      }
    } catch (err) {
      console.error('❌ Failed to load MCP backups:', err);
      setError('Unable to load backup history.');
    } finally {
      setLoading(false);
    }
  }, [provider]);

  useEffect(() => {
    fetchBackups();
  }, [fetchBackups]);

  const handleRestore = useCallback(
    async (filename: string) => {
      if (
        !window.confirm(
          `Restore backup "${filename}"? This will overwrite the current MCP configuration.`
        )
      ) {
        return;
      }

      setRestoring(filename);
      try {
        const response = await api.call<{ success: boolean; message?: string; error?: string }>({
          method: 'POST',
          path: '/system/backups/:provider/restore',
          params: { provider },
          body: { backupFilename: filename },
        });

        if (response.success) {
          info(response.message || 'Backup restored successfully.', 4000);
          await fetchBackups();
        } else {
          alert(response.error || 'Failed to restore backup.');
        }
      } catch (err) {
        console.error('❌ Failed to restore MCP backup:', err);
        alert('Failed to restore backup.');
      } finally {
        setRestoring(null);
      }
    },
    [fetchBackups, info, provider]
  );

  const handleRemoveAglitServers = useCallback(async () => {
    if (
      !window.confirm(
        'Remove all MCP servers previously created by the desktop app? This will back up your current config first.'
      )
    ) {
      return;
    }

    setRemoving(true);
    try {
      const response = await api.call<{
        success: boolean;
        removed?: number;
        removedByCli?: number;
        removedByFileEdit?: number;
        error?: string;
      }>({
        method: 'DELETE',
        path: '/system/mcp/:provider/aglit',
        params: { provider },
      });

      if (response.success) {
        const removedCount =
          response.removed ?? Math.max(response.removedByCli ?? 0, response.removedByFileEdit ?? 0);
        info(
          removedCount > 0
            ? `Removed ${removedCount} Aglit-managed MCP server${removedCount === 1 ? '' : 's'}.`
            : 'No Aglit-managed MCP servers were found.',
          4000
        );
        await fetchBackups();
      } else {
        alert(response.error || 'Failed to remove Aglit-managed servers.');
      }
    } catch (err) {
      console.error('❌ Failed to remove Aglit-managed servers:', err);
      alert('Failed to remove Aglit-managed servers.');
    } finally {
      setRemoving(false);
    }
  }, [fetchBackups, info, provider]);

  const formattedBackups = useMemo(() => {
    return backups.map(entry => ({
      ...entry,
      formattedDate: new Date(entry.timestamp).toLocaleString(),
      sizeLabel: `${Math.round(entry.size / 1024)} KB`,
    }));
  }, [backups]);

  return null;

  return (
    <div
      className={`p-4 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-4 ${className}`}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-sky-400" />
            <h4 className="text-sm font-semibold text-blue-100">{providerMeta.name}</h4>
          </div>
          <p className="mt-1 text-xs text-blue-200/70">{providerMeta.description}</p>
        </div>
        <button
          onClick={fetchBackups}
          disabled={loading}
          className="flex items-center gap-1 px-2 py-1 text-xs text-blue-200 border border-blue-400/40 rounded hover:bg-blue-500/10 disabled:opacity-50"
          title="Refresh backup history"
        >
          {loading ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <RefreshCcw className="w-3 h-3" />
          )}
          Refresh
        </button>
      </div>

      {showRestoreUpload && <BackupRestoreButton provider={provider} />}
      <div className="space-y-3">
        <div className="flex items-center justify-between text-xs text-blue-200/70">
          <span>Stored versions</span>
          <span>{formattedBackups.length} total</span>
        </div>

        {error && (
          <div className="text-xs text-red-300 bg-red-900/20 border border-red-600/40 rounded px-3 py-2">
            {error}
          </div>
        )}

        {formattedBackups.length === 0 && !loading && !error && (
          <div className="text-xs text-blue-200/60 bg-slate-800/40 border border-blue-400/20 rounded px-3 py-2">
            No backups recorded yet.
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
                  Restore
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 pt-2 border-t border-blue-400/20">
        <p className="text-[11px] text-blue-200/60">
          This will remove any MCP entries the desktop app previously created.
        </p>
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
          Remove Aglit MCP
        </button>
      </div>
    </div>
  );
}
