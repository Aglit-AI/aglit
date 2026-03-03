import { executeTool } from '@/hooks/useToolsAPI';
import { useTypedTranslation } from '@/i18n';
import { Agent } from '@/stores/agentStore';

import { useCallback, useEffect, useState } from 'react';

import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Key,
  Trash2,
} from 'lucide-react';

import { ApiKeyGenerator } from './ApiKeyGenerator';

interface ApiKey {
  id: string;
  name: string;
  key: string;
  createdAt: string;
  lastUsed?: string;
}

interface ApiKeysConfig {
  keys: ApiKey[];
}

interface ApiKeysPanelProps {
  agent: Agent;
}

export function ApiKeysPanel({ agent }: ApiKeysPanelProps) {
  const { t } = useTypedTranslation();
  const [config, setConfig] = useState<ApiKeysConfig>({
    keys: [],
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(new Set());

  // Guard clause for undefined agent
  if (!agent) {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex items-center justify-center py-16">
          <div className="text-sm text-slate-400">{t('agents.apiKeysPanel.noAgentSelected')}</div>
        </div>
      </div>
    );
  }
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 5;

  // Load current API keys
  useEffect(() => {
    const loadConfig = async () => {
      try {
        setLoading(true);
        const result = await executeTool({
          toolName: 'p1_agent',
          args: { action: 'list_api_keys', agentId: agent.id },
          x_aglit_ai_tool_reason: `UI: List API keys for ${agent.id}`,
        });
        if (!result.success || !result.data?.apiKeys) {
          throw new Error(result.error || t('agents.apiKeysPanel.failedToLoad'));
        }
        setConfig({
          keys: result.data.apiKeys.map(apiKey => ({
            ...apiKey,
            key: apiKey.key ?? '',
          })),
        });
      } catch (err) {
        console.warn(t('agents.apiKeysPanel.loadFallbackWarn'), err);
      } finally {
        setLoading(false);
      }
    };

    loadConfig();
  }, [agent.id, t]);

  const handleKeyGenerated = (newKey: ApiKey) => {
    setConfig(prev => ({
      ...prev,
      keys: [...prev.keys, newKey],
    }));

    // Show the key immediately
    setVisibleKeys(prev => new Set([...prev, newKey.id]));
    setCopiedKey(newKey.id);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleGenerationError = (errorMessage: string) => {
    setError(errorMessage);
  };

  const deleteApiKey = useCallback(
    async (keyId: string) => {
      try {
        setSaving(true);
        setError(null);
        const result = await executeTool({
          toolName: 'p1_agent',
          args: { action: 'delete_api_key', agentId: agent.id, apiKeyId: keyId },
          x_aglit_ai_tool_reason: `UI: Delete API key ${keyId}`,
        });
        if (!result.success) {
          throw new Error(result.error || t('agents.apiKeysPanel.failedToDelete'));
        }

        setConfig(prev => ({
          ...prev,
          keys: prev.keys.filter(key => key.id !== keyId),
        }));

        // Remove from visible keys
        setVisibleKeys(prev => {
          const newSet = new Set(prev);
          newSet.delete(keyId);
          return newSet;
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : t('agents.apiKeysPanel.failedToDelete'));
      } finally {
        setSaving(false);
      }
    },
    [agent.id, t]
  );

  const toggleKeyVisibility = (keyId: string) => {
    setVisibleKeys(prev => {
      const newSet = new Set(prev);
      if (newSet.has(keyId)) {
        newSet.delete(keyId);
      } else {
        newSet.add(keyId);
      }
      return newSet;
    });
  };

  const copyToClipboard = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (err) {
        console.error(t('agents.apiKeysPanel.copyFailed'), err);
        return false;
      }
    },
    [t]
  );

  const handleCopyKey = useCallback(
    async (keyId: string, key: string) => {
      const success = await copyToClipboard(key);
      if (success) {
        setCopiedKey(keyId);
        setTimeout(() => setCopiedKey(null), 2000);
      }
    },
    [copyToClipboard]
  );

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const maskKey = (key: string) => {
    if (key.length <= 8) return '••••••••';
    return key.substring(0, 4) + '••••••••' + key.substring(key.length - 4);
  };

  // Check if a key is already truncated (from server) vs a full key (newly created)
  const isKeyTruncated = (key: string) => {
    return key.includes('••••••••') || !key.startsWith('sk_');
  };

  if (loading) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center">
        <div className="text-slate-500">{t('agents.apiKeysPanel.loading')}</div>
      </div>
    );
  }

  // Pagination calculations
  const totalPages = Math.ceil(config.keys.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const paginatedKeys = config.keys.slice(startIndex, endIndex);

  const goToPage = (page: number) => {
    setCurrentPage(Math.max(1, Math.min(page, totalPages)));
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-3">
          <div className="flex items-center gap-2 text-red-800 dark:text-red-200">
            <AlertTriangle size={14} />
            <span className="text-sm font-medium">{t('common.status.error')}</span>
          </div>
          <p className="text-xs text-red-700 dark:text-red-300 mt-1">{error}</p>
        </div>
      )}

      {/* Existing API Keys */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <ApiKeyGenerator
            agentId={agent.id}
            variant="compact"
            onKeyGenerated={handleKeyGenerated}
            onError={handleGenerationError}
            className="ml-auto inline-flex"
          />
        </div>

        {totalPages > 1 && (
          <div className="mt-2 flex items-center justify-end gap-1">
            <button
              onClick={() => goToPage(currentPage - 1)}
              disabled={currentPage === 1}
              className="p-1 text-slate-500 hover:text-slate-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronLeft size={14} />
            </button>
            <span className="px-2 text-xs text-slate-400">
              {t('agents.apiKeysPanel.pageOf', { page: currentPage, total: totalPages })}
            </span>
            <button
              onClick={() => goToPage(currentPage + 1)}
              disabled={currentPage === totalPages}
              className="p-1 text-slate-500 hover:text-slate-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}

        <div className="space-y-2">
          {paginatedKeys.map(apiKey => {
            const isVisible = visibleKeys.has(apiKey.id);
            const isCopied = copiedKey === apiKey.id;
            const keyTruncated = isKeyTruncated(apiKey.key);

            return (
              <div
                key={apiKey.id}
                className="bg-slate-900/50 rounded-lg p-3 border border-slate-700/60"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <h5 className="text-sm font-medium text-slate-100 truncate">{apiKey.name}</h5>
                      {keyTruncated && (
                        <span className="text-xs bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 rounded">
                          {t('common.action.hide')}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 mb-2">
                      <code className="bg-slate-950/60 px-2 py-1 rounded text-xs font-mono text-slate-200 flex-1 min-w-0 truncate">
                        {keyTruncated ? apiKey.key : isVisible ? apiKey.key : maskKey(apiKey.key)}
                      </code>
                      {!keyTruncated && (
                        <button
                          onClick={() => toggleKeyVisibility(apiKey.id)}
                          className="p-1 text-slate-400 hover:text-slate-200"
                          title={
                            isVisible
                              ? t('agents.apiKeysPanel.hideKey')
                              : t('agents.apiKeysPanel.showKey')
                          }
                        >
                          {isVisible ? <EyeOff size={12} /> : <Eye size={12} />}
                        </button>
                      )}
                      {!keyTruncated && (
                        <button
                          onClick={() => handleCopyKey(apiKey.id, apiKey.key)}
                          className="p-1 text-slate-400 hover:text-slate-200"
                          title={t('agents.apiKeysPanel.copyToClipboard')}
                        >
                          <Copy size={12} />
                        </button>
                      )}
                      {!keyTruncated && isCopied && (
                        <span className="text-xs text-green-600 dark:text-green-400">
                          {t('common.publish.copied')}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between">
                      <div className="text-xs text-slate-400">
                        {t('agents.apiKeysPanel.created', { date: formatDate(apiKey.createdAt) })}
                        {apiKey.lastUsed
                          ? ` • ${t('agents.apiKeysPanel.lastUsed', {
                              date: formatDate(apiKey.lastUsed),
                            })}`
                          : ''}
                      </div>
                    </div>
                  </div>

                  <button
                    onClick={() => deleteApiKey(apiKey.id)}
                    disabled={saving}
                    className="p-1.5 text-red-400 hover:text-red-200 hover:bg-red-900/20 rounded transition-colors"
                    title={t('agents.apiKeysPanel.deleteApiKey')}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            );
          })}

          {config.keys.length === 0 && (
            <div className="text-center py-6 text-slate-400">
              <Key size={24} className="mx-auto mb-2 opacity-50" />
              <p className="text-sm">{t('agents.apiKeysPanel.noKeys')}</p>
              <p className="text-xs text-slate-500">{t('agents.apiKeysPanel.generateFirstHint')}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
