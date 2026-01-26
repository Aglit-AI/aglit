import { useTypedTranslation } from '@/i18n';

import { useEffect, useState } from 'react';

import { AlertCircle, Clock, RotateCcw, Trash2 } from 'lucide-react';

import { executeTool } from '../../../hooks/useToolsAPI';
import type { ToolOutput } from '../../../hooks/useToolsAPI';

// Extract the 'list_versions' variant from the discriminated union
type P1SystemToolListVersionsOutput = Extract<ToolOutput<'p1_tool'>, { action: 'list_versions' }>;
type Version = NonNullable<P1SystemToolListVersionsOutput['versions']>[number];
type StoredToolDefinition = Version['tool'];

interface VersionsTabProps {
  tool: {
    id: string;
    name: string;
    isCustom?: boolean;
    isDefault?: boolean;
  };
}

export function VersionsTab({ tool }: VersionsTabProps) {
  const { t } = useTypedTranslation();
  const [versions, setVersions] = useState<Version[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<{ [key: string]: boolean }>({});

  const resolveToolType = (tool: StoredToolDefinition): string => {
    if (tool.type && typeof tool.type === 'string') {
      return tool.type;
    }
    if (Array.isArray(tool.categories) && tool.categories.length > 0) {
      return tool.categories[0];
    }
    return t('toolManagement.versions.customType');
  };

  useEffect(() => {
    loadVersions();
  }, [tool.id]);

  const loadVersions = async () => {
    if (!tool.isCustom) {
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setError(null);

      const response = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'list_versions' as const, toolId: tool.id },
        x_aglit_ai_tool_reason: 'UI: Load tool versions',
      });
      if (!response.success) {
        throw new Error(response.error || 'Failed to load versions');
      }

      const data = response.data as { versions?: Version[] } | undefined;
      setVersions(data?.versions ?? []);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load versions';
      console.error('Failed to load versions:', err);
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const handleRollback = async (version: number) => {
    if (!confirm(t('toolManagement.versions.rollbackConfirm', { version }))) {
      return;
    }

    const actionKey = `rollback-${version}`;
    try {
      setActionLoading(prev => ({ ...prev, [actionKey]: true }));

      const response = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'rollback', toolId: tool.id, version },
        x_aglit_ai_tool_reason: 'UI: Roll back tool version',
      });
      if (!response.success) {
        throw new Error(response.error || 'Failed to rollback');
      }

      // Reload versions to show updated state
      await loadVersions();
    } catch (err: any) {
      console.error('Failed to rollback:', err);
      alert(t('toolManagement.versions.rollbackFailed', { error: err.message }));
    } finally {
      setActionLoading(prev => ({ ...prev, [actionKey]: false }));
    }
  };

  const handleDeleteVersion = async (version: number) => {
    if (!confirm(t('toolManagement.versions.deleteConfirm', { version }))) {
      return;
    }

    const actionKey = `delete-${version}`;
    try {
      setActionLoading(prev => ({ ...prev, [actionKey]: true }));

      const response = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'delete', toolId: tool.id, version },
        x_aglit_ai_tool_reason: 'UI: Delete tool version',
      });
      if (!response.success) {
        throw new Error(response.error || 'Failed to delete tool version');
      }

      // Reload versions to show updated state
      await loadVersions();
    } catch (err: any) {
      console.error('Failed to delete version:', err);
      alert(t('toolManagement.versions.deleteFailed', { error: err.message }));
    } finally {
      setActionLoading(prev => ({ ...prev, [actionKey]: false }));
    }
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleString();
  };

  if (!tool.isCustom) {
    return (
      <div className="min-h-full bg-slate-950/50">
        <div className="max-w-2xl mx-auto py-16 px-8 text-center">
          <AlertCircle className="w-12 h-12 text-slate-500 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-slate-100 mb-2">
            {t('toolManagement.versions.noHistory')}
          </h3>
          <p className="text-sm text-slate-400">
            {t('toolManagement.versions.noHistoryDescription')}
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-full bg-slate-950/50">
        <div className="max-w-2xl mx-auto py-16 px-8 text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-sky-500 mx-auto mb-4"></div>
          <p className="text-sm text-slate-400">{t('toolManagement.versions.loading')}</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-full bg-slate-950/50">
        <div className="max-w-2xl mx-auto py-16 px-8 text-center">
          <AlertCircle className="w-12 h-12 text-red-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-slate-100 mb-2">
            {t('toolManagement.versions.loadFailed')}
          </h3>
          <p className="text-sm text-slate-400 mb-4">{error}</p>
          <button
            onClick={loadVersions}
            className="px-4 py-2 rounded-lg bg-slate-800 text-slate-100 hover:bg-slate-700 transition-colors"
          >
            {t('common.action.retry')}
          </button>
        </div>
      </div>
    );
  }

  if (versions.length === 0) {
    return (
      <div className="min-h-full bg-slate-950/50">
        <div className="max-w-2xl mx-auto py-16 px-8 text-center">
          <Clock className="w-12 h-12 text-slate-500 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-slate-100 mb-2">
            {t('toolManagement.versions.noVersions')}
          </h3>
          <p className="text-sm text-slate-400">
            {t('toolManagement.versions.noVersionsDescription')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full bg-slate-950/50">
      <div className="max-w-4xl mx-auto py-8 px-8">
        <div className="mb-6">
          <h3 className="text-lg font-semibold text-slate-100 mb-2">
            {t('toolManagement.versions.title')}
          </h3>
          <p className="text-sm text-slate-400">{t('toolManagement.versions.description')}</p>
        </div>

        <div className="space-y-4">
          {versions.map(version => (
            <div
              key={version.version}
              className={`border rounded-lg p-4 ${
                version.isLatest
                  ? 'border-sky-500/40 bg-sky-900/30'
                  : 'border-slate-800 bg-slate-950/40'
              }`}
            >
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <div className="flex items-center gap-3 mb-2">
                    <h4 className="text-lg font-semibold text-slate-100">
                      {t('toolManagement.versions.version', { version: version.version })}
                    </h4>
                    {version.isLatest && (
                      <span className="px-2 py-1 text-xs font-medium bg-sky-800/50 text-sky-200 rounded-full">
                        {t('toolManagement.versions.current')}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm text-slate-300 mb-3">
                    <div>
                      <span className="font-medium">{t('toolManagement.versions.toolName')}:</span>{' '}
                      {version.tool.displayName || version.tool.name}
                    </div>
                    <div>
                      <span className="font-medium">{t('toolManagement.versions.type')}:</span>{' '}
                      {resolveToolType(version.tool)}
                    </div>
                    <div>
                      <span className="font-medium">{t('toolManagement.versions.created')}:</span>{' '}
                      {formatDate(version.createdAt)}
                    </div>
                    <div>
                      <span className="font-medium">
                        {t('toolManagement.versions.lastUpdated')}:
                      </span>{' '}
                      {formatDate(version.updatedAt)}
                    </div>
                  </div>

                  {version.tool.description && (
                    <p className="text-sm text-slate-300 mb-3">{version.tool.description}</p>
                  )}
                </div>

                <div className="flex items-center gap-2 ml-4">
                  {!version.isLatest && (
                    <button
                      onClick={() => handleRollback(version.version)}
                      disabled={actionLoading[`rollback-${version.version}`]}
                      className="p-2 text-slate-400 hover:text-sky-200 hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      title={t('toolManagement.versions.rollbackTooltip')}
                    >
                      {actionLoading[`rollback-${version.version}`] ? (
                        <div className="w-4 h-4 border-2 border-sky-500 border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <RotateCcw size={16} />
                      )}
                    </button>
                  )}

                  {versions.length > 1 && (
                    <button
                      onClick={() => handleDeleteVersion(version.version)}
                      disabled={actionLoading[`delete-${version.version}`]}
                      className="p-2 text-slate-400 hover:text-red-300 hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      title={t('toolManagement.versions.deleteTooltip')}
                    >
                      {actionLoading[`delete-${version.version}`] ? (
                        <div className="w-4 h-4 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <Trash2 size={16} />
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
