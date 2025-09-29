import { History, ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import api from '../../hooks/api';

interface Backup {
  filename: string;
  timestamp: string;
  size: number;
}

interface BackupRestoreButtonProps {
  provider: 'claude-desktop' | 'claude-cli';
}

export function BackupRestoreButton({ provider }: BackupRestoreButtonProps) {
  const [backups, setBackups] = useState<Backup[]>([]);
  const [loading, setLoading] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);

  const loadBackups = useCallback(async () => {
    try {
      setLoading(true);
      const response = await api.call<{ success: boolean; backups: Backup[] }>({
        method: 'GET',
        path: '/system/backups/:provider',
        params: { provider }
      });

      if (response.success) {
        setBackups(response.backups || []);
      }
    } catch (error) {
      console.error('Failed to load backups:', error);
    } finally {
      setLoading(false);
    }
  }, [provider]);

  useEffect(() => {
    loadBackups();
  }, [loadBackups]);

  const handleRestoreBackup = useCallback(async (backupFilename: string) => {
    if (!window.confirm(`Restore backup from ${formatTimestamp(backups.find(b => b.filename === backupFilename)?.timestamp || '')}?\n\nThis will replace your current configuration.`)) {
      return;
    }

    try {
      setRestoring(backupFilename);
      const response = await api.call<{ success: boolean; message: string; error?: string }>({
        method: 'POST',
        path: '/system/backups/:provider/restore',
        params: { provider },
        body: { backupFilename }
      });

      if (response.success) {
        alert('✅ ' + response.message);
        setShowDropdown(false);
        // Reload backups to show the new pre-restore backup
        await loadBackups();
      } else {
        alert('❌ Failed to restore backup: ' + (response.error || 'Unknown error'));
      }
    } catch (error) {
      console.error('Failed to restore backup:', error);
      alert('❌ Failed to restore backup');
    } finally {
      setRestoring(null);
    }
  }, [provider, backups, loadBackups]);

  const formatTimestamp = (timestamp: string): string => {
    if (!timestamp) return '';

    const date = new Date(timestamp);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins} minute${diffMins !== 1 ? 's' : ''} ago`;
    if (diffHours < 24) return `${diffHours} hour${diffHours !== 1 ? 's' : ''} ago`;
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays} days ago`;

    return date.toLocaleDateString();
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes}B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  };

  const hasBackups = backups.length > 0;

  return (
    <div className="relative">
      <button
        onClick={() => setShowDropdown(!showDropdown)}
        disabled={!hasBackups || loading}
        className={`flex items-center gap-2 px-3 py-2 text-sm font-medium rounded-lg transition-colors ${
          hasBackups && !loading
            ? 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700'
            : 'text-neutral-400 dark:text-neutral-600 cursor-not-allowed'
        }`}
        title={hasBackups ? 'Restore from backup' : 'No backups available'}
      >
        <History className="w-4 h-4" />
        <span>Restore Backup</span>
        {hasBackups && <ChevronDown className={`w-4 h-4 transition-transform ${showDropdown ? 'rotate-180' : ''}`} />}
        {loading && <span className="text-xs">(Loading...)</span>}
      </button>

      {showDropdown && hasBackups && (
        <>
          {/* Backdrop to close dropdown */}
          <div
            className="fixed inset-0 z-40"
            onClick={() => setShowDropdown(false)}
          />

          {/* Dropdown menu */}
          <div className="absolute bottom-full left-0 mb-2 w-80 max-h-96 overflow-y-auto bg-white dark:bg-neutral-800 rounded-lg shadow-xl border border-neutral-200 dark:border-neutral-700 z-50">
            <div className="p-2 border-b border-neutral-200 dark:border-neutral-700">
              <p className="text-xs font-semibold text-neutral-700 dark:text-neutral-300 px-2 py-1">
                Available Backups ({backups.length})
              </p>
            </div>
            <div className="p-1">
              {backups.slice(0, 10).map((backup) => (
                <button
                  key={backup.filename}
                  onClick={() => handleRestoreBackup(backup.filename)}
                  disabled={restoring === backup.filename}
                  className="w-full text-left px-3 py-2 rounded hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100 truncate">
                        {formatTimestamp(backup.timestamp)}
                      </p>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                        {backup.filename}
                      </p>
                    </div>
                    <span className="text-xs text-neutral-400 dark:text-neutral-500 flex-shrink-0">
                      {formatFileSize(backup.size)}
                    </span>
                  </div>
                  {restoring === backup.filename && (
                    <p className="text-xs text-blue-600 dark:text-blue-400 mt-1">
                      Restoring...
                    </p>
                  )}
                </button>
              ))}
            </div>
            {backups.length > 10 && (
              <div className="p-2 border-t border-neutral-200 dark:border-neutral-700">
                <p className="text-xs text-neutral-500 dark:text-neutral-400 text-center">
                  Showing 10 most recent backups
                </p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}