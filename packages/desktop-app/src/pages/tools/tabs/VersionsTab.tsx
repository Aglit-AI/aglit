import React, { useEffect, useState } from 'react';

import { AlertCircle, Clock, Download, RotateCcw, Trash2 } from 'lucide-react';

import api from '../../../hooks/api';

interface Version {
  version: number;
  isLatest: boolean;
  createdAt: string;
  updatedAt: string;
  tool: {
    name: string;
    description: string;
    type: string;
  };
}

interface VersionsTabProps {
  tool: {
    id: string;
    name: string;
    isCustom?: boolean;
    isDefault?: boolean;
  };
}

export function VersionsTab({ tool }: VersionsTabProps) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<{ [key: string]: boolean }>({});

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

      const response = await api.call({
        method: 'GET',
        path: `/user/tools/${tool.id}/versions`,
      });

      setVersions(response.versions || []);
    } catch (err: any) {
      console.error('Failed to load versions:', err);
      setError(err.message || 'Failed to load versions');
    } finally {
      setLoading(false);
    }
  };

  const handleRollback = async (version: number) => {
    if (!confirm(`Rollback to version ${version}? This will make it the current version.`)) {
      return;
    }

    const actionKey = `rollback-${version}`;
    try {
      setActionLoading(prev => ({ ...prev, [actionKey]: true }));

      await api.call({
        method: 'POST',
        path: `/user/tools/${tool.id}/rollback`,
        body: { version },
      });

      // Reload versions to show updated state
      await loadVersions();
    } catch (err: any) {
      console.error('Failed to rollback:', err);
      alert(`Failed to rollback: ${err.message}`);
    } finally {
      setActionLoading(prev => ({ ...prev, [actionKey]: false }));
    }
  };

  const handleDeleteVersion = async (version: number) => {
    if (!confirm(`Delete version ${version}? This action cannot be undone.`)) {
      return;
    }

    const actionKey = `delete-${version}`;
    try {
      setActionLoading(prev => ({ ...prev, [actionKey]: true }));

      await api.call({
        method: 'DELETE',
        path: `/user/tools/${tool.id}`,
        body: { version },
      });

      // Reload versions to show updated state
      await loadVersions();
    } catch (err: any) {
      console.error('Failed to delete version:', err);
      alert(`Failed to delete version: ${err.message}`);
    } finally {
      setActionLoading(prev => ({ ...prev, [actionKey]: false }));
    }
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleString();
  };

  if (!tool.isCustom) {
    return (
      <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
        <div className="max-w-2xl mx-auto py-16 px-8 text-center">
          <AlertCircle className="w-12 h-12 text-neutral-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
            No Version History
          </h3>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Version history is only available for custom tools. Built-in tools don't have version
            tracking.
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
        <div className="max-w-2xl mx-auto py-16 px-8 text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-sky-500 mx-auto mb-4"></div>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">Loading versions...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
        <div className="max-w-2xl mx-auto py-16 px-8 text-center">
          <AlertCircle className="w-12 h-12 text-red-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
            Failed to Load Versions
          </h3>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mb-4">{error}</p>
          <button
            onClick={loadVersions}
            className="px-4 py-2 bg-sky-500 text-white rounded-lg hover:bg-sky-600 transition-colors"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (versions.length === 0) {
    return (
      <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
        <div className="max-w-2xl mx-auto py-16 px-8 text-center">
          <Clock className="w-12 h-12 text-neutral-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
            No Versions Found
          </h3>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            This custom tool hasn't been saved yet, so there are no versions to display.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
      <div className="max-w-4xl mx-auto py-8 px-8">
        <div className="mb-6">
          <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
            Version History
          </h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            Track changes and manage versions of your custom tool. You can rollback to any previous
            version.
          </p>
        </div>

        <div className="space-y-4">
          {versions.map(version => (
            <div
              key={version.version}
              className={`border rounded-lg p-4 ${
                version.isLatest
                  ? 'border-sky-200 bg-sky-50 dark:border-sky-800 dark:bg-sky-900/20'
                  : 'border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900'
              }`}
            >
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <div className="flex items-center gap-3 mb-2">
                    <h4 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                      Version {version.version}
                    </h4>
                    {version.isLatest && (
                      <span className="px-2 py-1 text-xs font-medium bg-sky-100 text-sky-800 dark:bg-sky-800 dark:text-sky-200 rounded-full">
                        Current
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm text-neutral-600 dark:text-neutral-400 mb-3">
                    <div>
                      <span className="font-medium">Tool Name:</span>{' '}
                      {(version.tool as any).displayName || version.tool.name}
                    </div>
                    <div>
                      <span className="font-medium">Type:</span> {version.tool.type}
                    </div>
                    <div>
                      <span className="font-medium">Created:</span> {formatDate(version.createdAt)}
                    </div>
                    <div>
                      <span className="font-medium">Last Updated:</span>{' '}
                      {formatDate(version.updatedAt)}
                    </div>
                  </div>

                  {version.tool.description && (
                    <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
                      {version.tool.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2 ml-4">
                  {!version.isLatest && (
                    <button
                      onClick={() => handleRollback(version.version)}
                      disabled={actionLoading[`rollback-${version.version}`]}
                      className="p-2 text-neutral-500 hover:text-sky-600 hover:bg-sky-50 dark:hover:text-sky-400 dark:hover:bg-sky-900/20 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      title="Rollback to this version"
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
                      className="p-2 text-neutral-500 hover:text-red-600 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-900/20 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      title="Delete this version"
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
