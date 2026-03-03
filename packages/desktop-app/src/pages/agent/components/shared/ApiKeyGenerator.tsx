import { useTypedTranslation } from '@/i18n';

import { useState } from 'react';
import ReactDOM from 'react-dom';

import { AlertTriangle, Copy, Key, Plus } from 'lucide-react';

import { ROOT_AGENT_ID } from '../../../../components/chat/dialog/types';
import { executeTool } from '../../../../hooks/useToolsAPI';

interface ApiKey {
  id: string;
  name: string;
  key: string;
  createdAt: string;
  lastUsed?: string;
}

interface ApiKeyGeneratorProps {
  agentId?: string;
  defaultKeyName?: string;
  placeholder?: string;
  variant?: 'full' | 'inline' | 'compact';
  showFullForm?: boolean;
  onGenerateApiKey?: (apiKeyName: string) => Promise<ApiKey>;
  onKeyGenerated?: (apiKey: ApiKey) => void;
  onError?: (error: string) => void;
  className?: string;
}

export function ApiKeyGenerator({
  agentId,
  defaultKeyName,
  placeholder,
  variant = 'full',
  showFullForm = true,
  onGenerateApiKey,
  onKeyGenerated,
  onError,
  className = '',
}: ApiKeyGeneratorProps) {
  const { t } = useTypedTranslation();
  const [keyName, setKeyName] = useState(defaultKeyName || '');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generatedKey, setGeneratedKey] = useState<ApiKey | null>(null);
  const [copied, setCopied] = useState(false);
  const keyNamePlaceholder = placeholder ?? t('agents.apiKeyGenerator.placeholder');

  const generateApiKey = async () => {
    const finalKeyName = keyName.trim();

    if (!finalKeyName) {
      const errorMsg = t('agents.apiKeyGenerator.enterNameError');
      setError(errorMsg);
      onError?.(errorMsg);
      return;
    }

    try {
      setGenerating(true);
      setError(null);

      let newKey: ApiKey;
      if (onGenerateApiKey) {
        newKey = await onGenerateApiKey(finalKeyName);
      } else {
        if (!agentId) {
          throw new Error(t('agents.apiKeyGenerator.failedCreate'));
        }

        const result = await executeTool({
          toolName: 'p1_agent',
          args: {
            action: 'create_api_key' as const,
            agentId,
            apiKeyName: finalKeyName,
          },
          x_aglit_ai_tool_reason: 'UI: Create agent API key',
          agentId: ROOT_AGENT_ID, // System tools must use root-agent
        });

        if (!result.success || !result.data) {
          throw new Error(result.error || t('agents.apiKeyGenerator.failedCreate'));
        }

        // result.data is typed as P1Agent_CreateApiKeyOutput via InferToolOutput
        newKey = {
          id: result.data.keyId ?? '',
          key: result.data.apiKey ?? '',
          name: result.data.name ?? '',
          createdAt: result.data.createdAt ?? '',
        };
      }

      setGeneratedKey(newKey);
      setKeyName('');

      // Auto-copy to clipboard
      await copyToClipboard(newKey.key);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);

      // Notify parent component
      onKeyGenerated?.(newKey);
    } catch (err) {
      const errorMsg =
        err instanceof Error ? err.message : t('agents.apiKeyGenerator.failedGenerate');
      setError(errorMsg);
      onError?.(errorMsg);
    } finally {
      setGenerating(false);
    }
  };

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (err) {
      console.error(t('agents.apiKeyGenerator.copyFailed'), err);
      return false;
    }
  };

  const handleCopyKey = async (key: string) => {
    const success = await copyToClipboard(key);
    if (success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const dismissGeneratedKey = () => {
    setGeneratedKey(null);
    setCopied(false);
  };

  // Compact variant for inline use (like in RemoteAccessModal)
  if (variant === 'compact') {
    const [showNameDialog, setShowNameDialog] = useState(false);

    const handleGenerateClick = () => {
      // Show dialog for naming
      if (defaultKeyName) {
        setKeyName(defaultKeyName);
      }
      setError(null); // Clear any existing errors
      setShowNameDialog(true);
    };

    const handleNameSubmit = () => {
      generateApiKey();
      // Don't close the dialog - let it show the generated key
    };

    const handleCancel = () => {
      setShowNameDialog(false);
      setKeyName('');
      setError(null); // Clear any errors when canceling
      setGeneratedKey(null); // Clear generated key when canceling
    };

    return (
      <>
        <div className={className}>
          <button
            onClick={handleGenerateClick}
            disabled={generating || showNameDialog}
            className="flex items-center gap-1 px-2 py-0.5 text-[10px] bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors disabled:opacity-50"
          >
            <Key className="h-2.5 w-2.5" />
            {generating
              ? t('agents.apiKeyGenerator.creatingAction')
              : t('agents.apiKeyGenerator.createAction')}
          </button>
        </div>

        {/* Dialog overlay for naming and showing generated key */}
        {showNameDialog &&
          ReactDOM.createPortal(
            <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
              <div className="bg-white rounded-lg shadow-xl p-6 w-96 max-w-md mx-4 dark:bg-slate-950 dark:border dark:border-slate-700">
                {!generatedKey ? (
                  // Naming form
                  <>
                    <div className="flex items-center gap-2 mb-4">
                      <Key className="h-5 w-5 text-blue-600" />
                      <h3 className="text-lg font-medium text-gray-900 dark:text-slate-100">
                        {t('agents.apiKeyGenerator.nameDialogTitle')}
                      </h3>
                    </div>

                    {error && (
                      <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg dark:bg-red-950/30 dark:border-red-800">
                        <div className="text-sm text-red-800 dark:text-red-300">{error}</div>
                      </div>
                    )}

                    <div className="mb-4">
                      <label className="block text-sm font-medium text-gray-700 dark:text-slate-200 mb-2">
                        {t('agents.apiKeyGenerator.nameLabel')}
                      </label>
                      <input
                        type="text"
                        placeholder={t('agents.apiKeyGenerator.nameFieldPlaceholder')}
                        value={keyName}
                        onChange={e => setKeyName(e.target.value)}
                        onKeyPress={e => {
                          if (e.key === 'Enter') {
                            handleNameSubmit();
                          } else if (e.key === 'Escape') {
                            handleCancel();
                          }
                        }}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent bg-white text-gray-900 dark:bg-slate-900/70 dark:text-slate-100 dark:border-slate-700"
                        autoFocus
                      />
                    </div>

                    <div className="flex gap-3 justify-end">
                      <button
                        onClick={handleCancel}
                        className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors dark:text-slate-200 dark:bg-slate-800/60 dark:hover:bg-slate-800"
                      >
                        {t('common.action.cancel')}
                      </button>
                      <button
                        onClick={handleNameSubmit}
                        disabled={!keyName.trim() || generating}
                        className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        {generating
                          ? t('agents.apiKeyGenerator.generatingAction')
                          : t('agents.apiKeyGenerator.generateApiKeyAction')}
                      </button>
                    </div>
                  </>
                ) : (
                  // Generated key display
                  <>
                    <div className="flex items-center gap-2 mb-4">
                      <Key className="h-5 w-5 text-green-600 dark:text-green-300" />
                      <h3 className="text-lg font-medium text-gray-900 dark:text-slate-100">
                        {t('agents.apiKeyGenerator.generatedTitle')}
                      </h3>
                    </div>

                    <div className="mb-4">
                      <label className="block text-sm font-medium text-gray-700 dark:text-slate-200 mb-2">
                        {t('agents.apiKeyGenerator.nameLabel')}
                      </label>
                      <input
                        type="text"
                        value={generatedKey.name}
                        readOnly
                        className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-slate-700 rounded-lg bg-gray-50 dark:bg-slate-800/60 text-gray-900 dark:text-slate-100"
                      />
                    </div>

                    <div className="mb-4">
                      <label className="block text-sm font-medium text-gray-700 dark:text-slate-200 mb-2">
                        {t('agents.apiKeyGenerator.keyLabel')}
                      </label>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 px-3 py-2 text-sm font-mono bg-gray-100 dark:bg-slate-800/60 border border-gray-300 dark:border-slate-700 rounded-lg text-gray-800 dark:text-slate-100 truncate min-w-0">
                          {generatedKey.key}
                        </code>
                        <button
                          onClick={() => handleCopyKey(generatedKey.key)}
                          className="px-3 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 flex items-center gap-1 transition-colors flex-shrink-0"
                          title={t('agents.apiKeyGenerator.copyToClipboard')}
                        >
                          <Copy size={16} />
                          {copied ? t('common.publish.copied') : t('common.action.copy')}
                        </button>
                      </div>
                    </div>

                    <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg dark:bg-amber-900/25 dark:border-amber-700">
                      <div className="text-sm text-amber-800 dark:text-amber-300">
                        {t('agents.apiKeyGenerator.importantNotice')}
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        onClick={handleCancel}
                        className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors dark:text-slate-200 dark:bg-slate-800/60 dark:hover:bg-slate-800"
                      >
                        {t('common.action.done')}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>,
            document.body
          )}
      </>
    );
  }

  // Inline variant for smaller forms
  if (variant === 'inline') {
    return (
      <div className={className}>
        {error && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 mb-3 dark:bg-red-950/30 dark:border-red-800">
            <div className="flex items-center gap-2 text-red-800 dark:text-red-300">
              <AlertTriangle size={16} />
              <span className="font-medium">{t('common.status.error')}</span>
            </div>
            <p className="text-red-700 mt-1 text-sm dark:text-red-300">{error}</p>
          </div>
        )}

        {showFullForm && !generatedKey && (
          <div className="flex gap-2 mb-3">
            <input
              type="text"
              placeholder={keyNamePlaceholder}
              value={keyName}
              onChange={e => setKeyName(e.target.value)}
              onKeyPress={e => e.key === 'Enter' && generateApiKey()}
              className="flex-1 px-3 py-2 border border-gray-300 rounded-md bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm dark:bg-slate-900/70 dark:text-slate-100 dark:border-slate-700"
            />
            <button
              onClick={generateApiKey}
              disabled={!keyName.trim() || generating}
              className="px-4 py-2 bg-blue-500 text-white rounded-md hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              <Plus size={16} />
              {generating
                ? t('agents.apiKeyGenerator.generatingAction')
                : t('agents.apiKeyGenerator.generateAction')}
            </button>
          </div>
        )}

        {!showFullForm && !generatedKey && (
          <button
            onClick={generateApiKey}
            disabled={generating}
            className="flex items-center gap-2 px-4 py-2 bg-blue-500 text-white rounded-md hover:bg-blue-600 disabled:opacity-50"
          >
            <Key size={16} />
            {generating
              ? t('agents.apiKeyGenerator.generatingAction')
              : t('agents.apiKeyGenerator.generateApiKeyAction')}
          </button>
        )}

        {generatedKey && (
          <div className="bg-green-50 border border-green-200 rounded-lg p-4 dark:bg-green-900/25 dark:border-green-800">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center space-x-2">
                <Key className="h-4 w-4 text-green-600 dark:text-green-300" />
                <span className="text-sm font-medium text-green-900 dark:text-green-200">
                  {t('agents.apiKeyGenerator.generatedWithName', { name: generatedKey.name })}
                </span>
              </div>
              <button
                onClick={dismissGeneratedKey}
                className="text-gray-400 hover:text-gray-600 dark:text-slate-400 dark:hover:text-slate-200"
              >
                ✕
              </button>
            </div>
            <div className="flex items-center gap-2 mb-2">
              <code className="bg-green-100 px-2 py-1 rounded text-sm font-mono text-green-800 flex-1 dark:bg-green-900/40 dark:text-green-200">
                {generatedKey.key}
              </code>
              <button
                onClick={() => handleCopyKey(generatedKey.key)}
                className="p-1 text-green-600 hover:text-green-800 dark:text-green-300 dark:hover:text-green-200"
                title={t('agents.apiKeyGenerator.copyToClipboard')}
              >
                <Copy size={16} />
              </button>
              {copied && (
                <span className="text-xs text-green-600 dark:text-green-300">
                  {t('common.publish.copied')}
                </span>
              )}
            </div>
            <p className="text-xs text-green-600 dark:text-green-300">
              {t('agents.apiKeyGenerator.inlineImportantNotice')}
            </p>
          </div>
        )}
      </div>
    );
  }

  // Full variant for complete forms (like in ApiKeysPanel)
  return (
    <div className={className}>
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 mb-4 dark:bg-red-950/30 dark:border-red-800">
          <div className="flex items-center gap-2 text-red-800 dark:text-red-300">
            <AlertTriangle size={16} />
            <span className="font-medium">{t('common.status.error')}</span>
          </div>
          <p className="text-red-700 mt-1 dark:text-red-300">{error}</p>
        </div>
      )}

      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Key className="text-blue-500" size={20} />
          <h3 className="text-sm font-medium text-gray-900 dark:text-slate-100">
            {t('agents.apiKeyGenerator.generateNewTitle')}
          </h3>
        </div>

        {!generatedKey && (
          <>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder={keyNamePlaceholder}
                value={keyName}
                onChange={e => setKeyName(e.target.value)}
                onKeyPress={e => e.key === 'Enter' && generateApiKey()}
                className="flex-1 px-3 py-2 border border-gray-300 rounded-md bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent dark:bg-slate-900/70 dark:text-slate-100 dark:border-slate-700"
              />
              <button
                onClick={generateApiKey}
                disabled={!keyName.trim() || generating}
                className="px-4 py-2 bg-blue-500 text-white rounded-md hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                <Plus size={16} />
                {generating
                  ? t('agents.apiKeyGenerator.generatingAction')
                  : t('agents.apiKeyGenerator.generateAction')}
              </button>
            </div>

            <div className="text-sm text-amber-600 bg-amber-50 border border-amber-200 rounded-lg p-3">
              <div className="flex items-start gap-2">
                <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" />
                <div>{t('agents.apiKeyGenerator.fullImportantNotice')}</div>
              </div>
            </div>
          </>
        )}

        {generatedKey && (
          <div className="bg-green-50 border border-green-200 rounded-lg p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center space-x-2">
                <Key className="h-5 w-5 text-green-600 dark:text-green-300" />
                <span className="text-lg font-medium text-green-900 dark:text-green-200">
                  {t('agents.apiKeyGenerator.generatedSuccessTitle')}
                </span>
              </div>
              <button
                onClick={dismissGeneratedKey}
                className="text-gray-400 hover:text-gray-600 dark:text-slate-400 dark:hover:text-slate-200"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-sm font-medium text-green-800 dark:text-green-300">
                  {t('agents.apiKeyGenerator.nameWithColon')}
                </label>
                <p className="text-green-700 dark:text-green-300">{generatedKey.name}</p>
              </div>

              <div>
                <label className="text-sm font-medium text-green-800 dark:text-green-300">
                  {t('agents.apiKeyGenerator.keyWithColon')}
                </label>
                <div className="flex items-center gap-2 mt-1">
                  <code className="bg-green-100 px-3 py-2 rounded font-mono text-sm text-green-800 flex-1 dark:bg-green-900/40 dark:text-green-200">
                    {generatedKey.key}
                  </code>
                  <button
                    onClick={() => handleCopyKey(generatedKey.key)}
                    className="px-3 py-2 bg-green-600 text-white rounded hover:bg-green-700 flex items-center gap-1"
                    title={t('agents.apiKeyGenerator.copyToClipboard')}
                  >
                    <Copy size={16} />
                    {copied ? t('common.publish.copied') : t('common.action.copy')}
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-4 p-3 bg-amber-50 border border-amber-200 rounded-lg">
              <p className="text-sm text-amber-800 dark:text-amber-300">
                {t('agents.apiKeyGenerator.securityNotice')}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
