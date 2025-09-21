import React, { useState, useEffect } from 'react';
import { Plus, Trash2, Key, Copy, Eye, EyeOff, AlertTriangle } from 'lucide-react';
import { Agent } from '@/stores/agentStore';
import { GradientButton } from '../universal/GradientButton';
import api from '@/services/api';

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
  const [config, setConfig] = useState<ApiKeysConfig>({
    keys: [],
  });
  const [newKeyName, setNewKeyName] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(new Set());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Load current API keys
  useEffect(() => {
    const loadConfig = async () => {
      try {
        setLoading(true);
        const response = await api.call({ method: 'GET', path: `/agents/${agent.id}/api-keys` });
        if (response.data) {
          setConfig(response.data);
        }
      } catch (err) {
        console.warn('API keys config not found, using defaults');
      } finally {
        setLoading(false);
      }
    };

    loadConfig();
  }, [agent.id]);

  const generateApiKey = async () => {
    if (!newKeyName.trim()) {
      setError('Please enter a name for the API key');
      return;
    }

    try {
      setGenerating(true);
      setError(null);
      const response = await api.call({
        method: 'POST',
        path: `/agents/${agent.id}/api-keys`,
        body: { name: newKeyName.trim() }
      });

      const newKey = response.data || response;

      // Validate response structure
      if (!newKey || !newKey.id || !newKey.key) {
        console.error('Invalid API key response:', response);
        throw new Error('Invalid response from server');
      }

      setConfig(prev => ({
        ...prev,
        keys: [...prev.keys, newKey]
      }));
      setNewKeyName('');

      // Show the key immediately and copy to clipboard
      setVisibleKeys(prev => new Set([...prev, newKey.id]));
      await copyToClipboard(newKey.key);
      setCopiedKey(newKey.id);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate API key');
    } finally {
      setGenerating(false);
    }
  };

  const deleteApiKey = async (keyId: string) => {
    try {
      setSaving(true);
      setError(null);
      await api.call({ method: 'DELETE', path: `/agents/${agent.id}/api-keys/${keyId}` });

      setConfig(prev => ({
        ...prev,
        keys: prev.keys.filter(key => key.id !== keyId)
      }));

      // Remove from visible keys
      setVisibleKeys(prev => {
        const newSet = new Set(prev);
        newSet.delete(keyId);
        return newSet;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete API key');
    } finally {
      setSaving(false);
    }
  };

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

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (err) {
      console.error('Failed to copy to clipboard:', err);
      return false;
    }
  };

  const handleCopyKey = async (keyId: string, key: string) => {
    const success = await copyToClipboard(key);
    if (success) {
      setCopiedKey(keyId);
      setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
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
        <div className="text-gray-500">Loading API keys...</div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 p-8 pb-0 space-y-8">
        {/* Header */}
        <div>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-2">
            API Keys
          </h2>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Generate and manage API keys for secure access to this agent. API keys allow external applications to authenticate and use your agent.
          </p>
        </div>

        {error && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
            <div className="flex items-center gap-2 text-red-800 dark:text-red-200">
              <AlertTriangle size={16} />
              <span className="font-medium">Error</span>
            </div>
            <p className="text-red-700 dark:text-red-300 mt-1">{error}</p>
          </div>
        )}

        {/* Generate New API Key */}
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Key className="text-blue-500" size={20} />
            <h3 className="text-sm font-medium text-gray-900 dark:text-gray-100">
              Generate New API Key
            </h3>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              placeholder="Enter a name for this key (e.g., 'Production App', 'Mobile Client')"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              onKeyPress={(e) => e.key === 'Enter' && generateApiKey()}
              className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
            <button
              onClick={generateApiKey}
              disabled={!newKeyName.trim() || generating}
              className="px-4 py-2 bg-blue-500 text-white rounded-md hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              <Plus size={16} />
              {generating ? 'Generating...' : 'Generate'}
            </button>
          </div>

          <div className="text-sm text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3">
            <div className="flex items-start gap-2">
              <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
              <div>
                <strong>Important:</strong> API keys are only shown in full when first created. After that, they are permanently truncated for security. Make sure to copy and store them securely when generated.
              </div>
            </div>
          </div>
        </div>

        {/* Existing API Keys */}
        <div className="space-y-4">
          <h3 className="text-sm font-medium text-gray-900 dark:text-gray-100">
            Existing API Keys ({config.keys.length})
          </h3>

          <div className="space-y-3">
            {config.keys.map((apiKey) => {
              const isVisible = visibleKeys.has(apiKey.id);
              const isCopied = copiedKey === apiKey.id;
              const keyTruncated = isKeyTruncated(apiKey.key);

              return (
                <div
                  key={apiKey.id}
                  className="bg-gray-50 dark:bg-gray-800 rounded-lg p-4 border border-gray-200 dark:border-gray-700"
                >
                  <div className="flex items-start justify-between">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-2">
                        <h4 className="font-medium text-gray-900 dark:text-gray-100">
                          {apiKey.name}
                        </h4>
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                          {apiKey.id}
                        </span>
                        {keyTruncated && (
                          <span className="text-xs bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full">
                            Hidden
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 mb-2">
                        <code className="bg-gray-100 dark:bg-gray-900 px-2 py-1 rounded text-sm font-mono text-gray-800 dark:text-gray-200 flex-1 min-w-0">
                          {keyTruncated ? apiKey.key : (isVisible ? apiKey.key : maskKey(apiKey.key))}
                        </code>
                        {!keyTruncated && (
                          <button
                            onClick={() => toggleKeyVisibility(apiKey.id)}
                            className="p-1 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                            title={isVisible ? 'Hide key' : 'Show key'}
                          >
                            {isVisible ? <EyeOff size={16} /> : <Eye size={16} />}
                          </button>
                        )}
                        {!keyTruncated && (
                          <button
                            onClick={() => handleCopyKey(apiKey.id, apiKey.key)}
                            className="p-1 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                            title="Copy to clipboard"
                          >
                            <Copy size={16} />
                          </button>
                        )}
                        {keyTruncated && (
                          <span className="text-xs text-gray-500 dark:text-gray-400 italic">
                            Key hidden for security
                          </span>
                        )}
                        {!keyTruncated && isCopied && (
                          <span className="text-xs text-green-600 dark:text-green-400">
                            Copied!
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
                        <div>Created: {formatDate(apiKey.createdAt)}</div>
                        {apiKey.lastUsed && (
                          <div>Last used: {formatDate(apiKey.lastUsed)}</div>
                        )}
                      </div>
                    </div>

                    <button
                      onClick={() => deleteApiKey(apiKey.id)}
                      disabled={saving}
                      className="ml-4 p-2 text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-200 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-md transition-colors"
                      title="Delete API key"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
              );
            })}

            {config.keys.length === 0 && (
              <div className="text-center py-8 text-gray-500 dark:text-gray-400">
                <Key size={32} className="mx-auto mb-2 opacity-50" />
                <p>No API keys generated yet</p>
                <p className="text-sm">Generate your first API key above to get started</p>
              </div>
            )}
          </div>
        </div>

        {/* Usage Information */}
        <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
          <h4 className="font-medium text-blue-900 dark:text-blue-100 mb-2 text-sm">
            Using API Keys
          </h4>
          <div className="text-xs text-blue-800 dark:text-blue-200">
            <p>API keys provide secure access to your agent's tools and capabilities.</p>
          </div>
        </div>
      </div>
    </div>
  );
}