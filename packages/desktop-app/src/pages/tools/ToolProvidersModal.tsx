import { useTypedTranslation } from '@/i18n';

import { useEffect, useState } from 'react';
import ReactDOM from 'react-dom';

import type { McpProviderDef, McpStatusSummaryDef } from '@aglit-ai/types';

import { GradientButton } from '../../components/GradientButton';
import { executeTool } from '../../hooks/useToolsAPI';

interface ToolProvidersModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ToolProvidersModal({ isOpen, onClose }: ToolProvidersModalProps) {
  const { t } = useTypedTranslation();
  const [providers, setProviders] = useState<McpProviderDef[]>([]);
  const [status, setStatus] = useState<McpStatusSummaryDef | null>(null);
  const [loading, setLoading] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);

  const createEmptyProviderState = () => ({
    connectionType: 'http' as 'http' | 'stdio',
    name: '',
    url: '',
    description: '',
    command: '',
    args: '',
    env: '',
    projectPath: '',
    cliProvider: 'codex' as 'codex' | 'claude',
  });
  const [newProvider, setNewProvider] = useState(() => createEmptyProviderState());
  const openAddForm = () => {
    setNewProvider(createEmptyProviderState());
    setShowAddForm(true);
  };
  const closeAddForm = () => {
    setShowAddForm(false);
    setNewProvider(createEmptyProviderState());
  };
  const [isAdding, setIsAdding] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [providersPerPage] = useState(5); // 5 providers per page

  useEffect(() => {
    if (isOpen) {
      loadProviders();
      loadStatus();
    }
  }, [isOpen]);

  const loadProviders = async () => {
    try {
      setLoading(true);
      console.log('🔍 [ToolProvidersModal] Loading MCP providers...');
      const response = await executeTool({
        toolName: 'p1_mcp',
        args: { action: 'list' as const },
        x_aglit_ai_tool_reason: 'UI: Load MCP providers',
      });

      console.log('📋 [ToolProvidersModal] Provider response:', {
        success: response.success,
        providerCount: response.data?.providers?.length || 0,
        providers: response.data?.providers?.map(p => ({
          id: p.id,
          name: p.name,
          status: p.status,
          toolCount: p.tools?.length || 0,
        })),
      });

      if (response.success && response.data) {
        setProviders(response.data.providers ?? []);
      } else {
        console.error('❌ [ToolProvidersModal] Failed to load providers:', response.error);
      }
    } catch (error) {
      console.error('❌ [ToolProvidersModal] Error loading tool providers:', error);
    } finally {
      setLoading(false);
    }
  };

  const loadStatus = async () => {
    try {
      const response = await executeTool({
        toolName: 'p1_mcp',
        args: { action: 'status_summary' as const },
        x_aglit_ai_tool_reason: 'UI: Load MCP provider status summary',
      });

      console.log('📊 [ToolProvidersModal] Status response:', {
        success: response.success,
        summary: response.data?.summary,
      });

      if (response.success && response.data) {
        setStatus(response.data.summary ?? null);
      } else {
        console.error('❌ [ToolProvidersModal] Failed to load status:', response.error);
      }
    } catch (error) {
      console.error('❌ [ToolProvidersModal] Error loading provider status:', error);
    }
  };

  const parseArgsInput = (value: string): string[] => {
    if (!value || !value.trim()) {
      return [];
    }

    const trimmed = value.trim();
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map(item => String(item));
      }
    } catch (_) {
      // fall back to whitespace splitting
    }

    return trimmed
      .split(/\s+/)
      .map(entry => entry.trim())
      .filter(Boolean);
  };

  const parseEnvInput = (value: string): Record<string, string> | undefined => {
    if (!value || !value.trim()) {
      return undefined;
    }

    const trimmed = value.trim();
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const result: Record<string, string> = {};
        Object.entries(parsed as Record<string, any>).forEach(([key, val]) => {
          if (key) {
            result[key] = val === undefined || val === null ? '' : String(val);
          }
        });
        return Object.keys(result).length ? result : undefined;
      }
    } catch (_) {
      // Treat as KEY=VALUE lines
    }

    const env: Record<string, string> = {};
    trimmed.split(/\r?\n/).forEach(line => {
      const clean = line.trim();
      if (!clean) return;
      const [key, ...rest] = clean.split('=');
      const envKey = key.trim();
      if (!envKey) return;
      env[envKey] = rest.length ? rest.join('=').trim() : '';
    });

    return Object.keys(env).length ? env : undefined;
  };

  const handleAddProvider = async () => {
    const baseName = newProvider.name.trim();
    const connectionType = newProvider.connectionType;
    const trimmedUrl = newProvider.url.trim();
    const trimmedCommand = newProvider.command.trim();

    if (!baseName) {
      alert(t('toolManagement.mcp.validation.nameRequired'));
      return;
    }

    if (connectionType === 'http' && !trimmedUrl) {
      alert(t('toolManagement.mcp.validation.urlRequired'));
      return;
    }

    if (connectionType === 'stdio' && !trimmedCommand) {
      alert(t('toolManagement.mcp.validation.commandRequired'));
      return;
    }

    setIsAdding(true);
    try {
      const cliArgs = parseArgsInput(newProvider.args);
      const cliEnv = parseEnvInput(newProvider.env);
      const projectPath = newProvider.projectPath.trim();

      const response = await executeTool({
        toolName: 'p1_mcp',
        args: {
          action: 'create' as const,
          name: baseName,
          description: newProvider.description.trim() || undefined,
          connectionType: connectionType as 'http' | 'stdio',
          url: connectionType === 'http' ? trimmedUrl : undefined,
          cliConfig:
            connectionType === 'stdio'
              ? {
                  provider: newProvider.cliProvider,
                  command: trimmedCommand,
                  ...(cliArgs.length ? { args: cliArgs } : {}),
                  ...(cliEnv ? { env: cliEnv } : {}),
                  ...(projectPath ? { projectPath } : {}),
                }
              : undefined,
        },
        x_aglit_ai_tool_reason: 'UI: Add MCP provider',
      });

      if (response.success) {
        setNewProvider(createEmptyProviderState());
        setShowAddForm(false);
        await loadProviders();
        await loadStatus();
      } else {
        alert(response.error || t('toolManagement.mcp.addFailed'));
      }
    } catch (error) {
      console.error('Failed to add provider:', error);
      alert(t('toolManagement.mcp.addFailedRetry'));
    } finally {
      setIsAdding(false);
    }
  };

  const isHttpConnection = newProvider.connectionType === 'http';
  const isStdioConnection = newProvider.connectionType === 'stdio';
  const isAddDisabled =
    isAdding ||
    !newProvider.name.trim() ||
    (isHttpConnection && !newProvider.url.trim()) ||
    (isStdioConnection && !newProvider.command.trim());

  const handleRemoveProvider = async (providerId: string) => {
    if (!confirm(t('toolManagement.mcp.removeConfirm'))) {
      return;
    }

    try {
      setLoading(true);
      await executeTool({
        toolName: 'p1_mcp',
        args: { action: 'delete' as const, providerId },
        x_aglit_ai_tool_reason: 'UI: Remove MCP provider',
      });

      await loadProviders();
      await loadStatus();
    } catch (error) {
      console.error('Failed to remove provider:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleInitiateOAuth = async (providerId: string) => {
    try {
      const response = await executeTool({
        toolName: 'p1_mcp',
        args: { action: 'oauth' as const, providerId },
        x_aglit_ai_tool_reason: 'UI: Start MCP provider OAuth',
      });

      if (response.success && response.data?.authUrl) {
        // Open OAuth URL in browser
        window.open(response.data.authUrl, '_blank');
      }
    } catch (error) {
      console.error('Failed to initiate OAuth:', error);
    }
  };

  const handleTestConnection = async (providerId: string) => {
    try {
      setLoading(true);
      await executeTool({
        toolName: 'p1_mcp',
        args: { action: 'status' as const, providerId },
        x_aglit_ai_tool_reason: 'UI: Test MCP provider status',
      });

      await loadProviders();
      await loadStatus();
    } catch (error) {
      console.error('Failed to test connection:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleReconnect = async (providerId: string) => {
    try {
      setLoading(true);
      await executeTool({
        toolName: 'p1_mcp',
        args: { action: 'reconnect' as const, providerId },
        x_aglit_ai_tool_reason: 'UI: Reconnect MCP provider',
      });

      await loadProviders();
      await loadStatus();
    } catch (error) {
      console.error('Failed to reconnect:', error);
      alert(t('toolManagement.mcp.reconnectFailed'));
    } finally {
      setLoading(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'connected':
        return 'text-green-600 dark:text-green-400 bg-green-100 dark:bg-green-900/20';
      case 'disconnected':
        return 'text-slate-400 bg-slate-900/30';
      case 'error':
        return 'text-red-600 dark:text-red-400 bg-red-100 dark:bg-red-900/20';
      case 'authenticating':
        return 'text-yellow-600 dark:text-yellow-400 bg-yellow-100 dark:bg-yellow-900/20';
      default:
        return 'text-slate-400 bg-slate-900/30';
    }
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'connected':
        return t('common.status.connected');
      case 'disconnected':
        return t('common.status.disconnected');
      case 'error':
        return t('common.status.error');
      case 'authenticating':
        return t('toolManagement.mcp.providerCard.authenticating');
      default:
        return status;
    }
  };

  if (!isOpen) return null;

  return ReactDOM.createPortal(
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onClick={onClose}
    >
      <div
        className="bg-slate-950/90 border border-slate-800 text-slate-100 rounded-xl shadow-xl w-[800px] max-w-[95vw] max-h-[90vh] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="relative p-6 border-b border-slate-800 flex-shrink-0">
          <h2 className="text-lg font-semibold text-slate-100">{t('toolManagement.mcp.title')}</h2>
          <p className="text-sm text-slate-400 mt-1">{t('toolManagement.mcp.description')}</p>

          {status && (
            <div className="flex items-center gap-4 mt-3 text-xs">
              <span className="text-slate-400">
                {t('toolManagement.mcp.total')}: {status.total}
              </span>
              <span className="text-emerald-400">
                {t('toolManagement.mcp.connected')}: {status.connected}
              </span>
              <span className="text-slate-400">
                {t('toolManagement.mcp.disconnected')}: {status.disconnected}
              </span>
              {(status.errors ?? 0) > 0 && (
                <span className="text-red-400">
                  {t('toolManagement.mcp.errorsCount')}: {status.errors}
                </span>
              )}
            </div>
          )}

          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-2 rounded-md hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors"
            aria-label={t('common.action.close')}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M12 4L4 12M4 4l8 8"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto bg-slate-950/40">
          {loading && (
            <div className="p-6 text-center">
              <div className="inline-block animate-spin rounded-full h-6 w-6 border-b-2 border-sky-500"></div>
              <p className="mt-2 text-sm text-slate-400">{t('common.status.loading')}</p>
            </div>
          )}

          {!loading && (
            <>
              {/* Add Provider Section */}
              {showAddForm && (
                <div className="p-6 border-b border-slate-800">
                  <h3 className="text-md font-medium text-slate-100 mb-4">
                    {t('toolManagement.mcp.addServer')}
                  </h3>

                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-300 mb-2">
                        {t('toolManagement.mcp.connectionType')}
                      </label>
                      <div className="flex gap-3">
                        <label
                          className={`flex items-center gap-2 px-3 py-2 rounded-lg border transition-colors ${
                            isHttpConnection
                              ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                              : 'border-slate-700 text-slate-400 hover:bg-slate-900/40'
                          }`}
                        >
                          <input
                            type="radio"
                            name="connection-type"
                            value="http"
                            checked={isHttpConnection}
                            onChange={() =>
                              setNewProvider(prev => ({ ...prev, connectionType: 'http' }))
                            }
                          />
                          <span className="text-sm">{t('toolManagement.mcp.httpEndpoint')}</span>
                        </label>
                        <label
                          className={`flex items-center gap-2 px-3 py-2 rounded-lg border transition-colors ${
                            isStdioConnection
                              ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                              : 'border-slate-700 text-slate-400 hover:bg-slate-900/40'
                          }`}
                        >
                          <input
                            type="radio"
                            name="connection-type"
                            value="stdio"
                            checked={isStdioConnection}
                            onChange={() =>
                              setNewProvider(prev => ({ ...prev, connectionType: 'stdio' }))
                            }
                          />
                          <span className="text-sm">{t('toolManagement.mcp.cliStdio')}</span>
                        </label>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-slate-100 mb-1">
                          {t('toolManagement.mcp.name')}
                        </label>
                        <input
                          type="text"
                          value={newProvider.name}
                          onChange={e =>
                            setNewProvider(prev => ({ ...prev, name: e.target.value }))
                          }
                          className="w-full px-3 py-2 border border-slate-700 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-slate-100 placeholder-slate-500 bg-slate-900 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                          placeholder={t('toolManagement.mcp.form.providerNamePlaceholder')}
                        />
                      </div>

                      {isHttpConnection && (
                        <div>
                          <label className="block text-sm font-medium text-slate-100 mb-1">
                            {t('toolManagement.mcp.form.serverUrlLabel')}
                          </label>
                          <input
                            type="url"
                            value={newProvider.url}
                            onChange={e =>
                              setNewProvider(prev => ({ ...prev, url: e.target.value }))
                            }
                            className="w-full px-3 py-2 border border-slate-700 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-slate-100 placeholder-slate-500 bg-slate-900 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                            placeholder={t('toolManagement.mcp.form.serverUrlPlaceholder')}
                          />
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-100 mb-1">
                        {t('toolManagement.mcp.form.descriptionLabel')}
                      </label>
                      <input
                        type="text"
                        value={newProvider.description}
                        onChange={e =>
                          setNewProvider(prev => ({ ...prev, description: e.target.value }))
                        }
                        className="w-full px-3 py-2 border border-slate-700 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-slate-100 placeholder-slate-500 bg-slate-900 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                        placeholder={t('toolManagement.mcp.form.descriptionPlaceholder')}
                      />
                    </div>

                    {isStdioConnection && (
                      <div className="space-y-4">
                        <div>
                          <label className="block text-sm font-medium text-slate-100 mb-1">
                            {t('toolManagement.mcp.form.cliCommandLabel')}
                          </label>
                          <input
                            type="text"
                            value={newProvider.command}
                            onChange={e =>
                              setNewProvider(prev => ({ ...prev, command: e.target.value }))
                            }
                            className="w-full px-3 py-2 border border-slate-700 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-slate-100 placeholder-slate-500 bg-slate-900 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                            placeholder={t('toolManagement.mcp.form.cliCommandPlaceholder')}
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <label className="block text-sm font-medium text-slate-100 mb-1">
                              {t('toolManagement.mcp.form.argumentsLabel')}
                            </label>
                            <input
                              type="text"
                              value={newProvider.args}
                              onChange={e =>
                                setNewProvider(prev => ({ ...prev, args: e.target.value }))
                              }
                              className="w-full px-3 py-2 border border-slate-700 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-slate-100 placeholder-slate-500 bg-slate-900 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                              placeholder={t('toolManagement.mcp.form.argumentsPlaceholder')}
                            />
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-slate-100 mb-1">
                              {t('toolManagement.mcp.form.workingDirectoryLabel')}
                            </label>
                            <input
                              type="text"
                              value={newProvider.projectPath}
                              onChange={e =>
                                setNewProvider(prev => ({ ...prev, projectPath: e.target.value }))
                              }
                              className="w-full px-3 py-2 border border-slate-700 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-slate-100 placeholder-slate-500 bg-slate-900 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                              placeholder={t('toolManagement.mcp.form.workingDirectoryPlaceholder')}
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-sm font-medium text-slate-100 mb-1">
                            {t('toolManagement.mcp.form.environmentVariablesLabel')}
                          </label>
                          <textarea
                            value={newProvider.env}
                            onChange={e =>
                              setNewProvider(prev => ({ ...prev, env: e.target.value }))
                            }
                            className="w-full h-24 px-3 py-2 border border-slate-700 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-slate-100 placeholder-slate-500 bg-slate-900 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                            placeholder={t(
                              'toolManagement.mcp.form.environmentVariablesPlaceholder'
                            )}
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <label className="block text-sm font-medium text-slate-100 mb-1">
                              {t('toolManagement.mcp.form.cliProviderLabel')}
                            </label>
                            <select
                              value={newProvider.cliProvider}
                              onChange={e =>
                                setNewProvider(prev => ({
                                  ...prev,
                                  cliProvider: e.target.value as 'codex' | 'claude',
                                }))
                              }
                              className="w-full px-3 py-2 border border-slate-700 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-slate-100 placeholder-slate-500 bg-slate-900 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
                            >
                              <option value="codex">
                                {t('toolManagement.mcp.form.cliProvider.codex')}
                              </option>
                              <option value="claude">
                                {t('toolManagement.mcp.form.cliProvider.claude')}
                              </option>
                            </select>
                          </div>
                        </div>

                        <p className="text-xs text-slate-400">
                          {t('toolManagement.mcp.form.stdioHelp')}
                        </p>
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-3">
                      <button
                        onClick={closeAddForm}
                        className="px-4 py-2 text-sm font-medium text-slate-400 hover:text-slate-200 transition-colors"
                      >
                        {t('common.action.cancel')}
                      </button>
                      <GradientButton
                        onClick={handleAddProvider}
                        disabled={isAddDisabled}
                        variant="primary-light"
                        className="px-4 py-2"
                      >
                        {isAdding
                          ? t('toolManagement.mcp.connecting')
                          : t('toolManagement.mcp.addServerButton')}
                      </GradientButton>
                    </div>
                  </div>
                </div>
              )}

              {/* Providers List */}
              <div className="p-6">
                {providers.length === 0 ? (
                  <div className="text-center py-8">
                    <div className="text-slate-500 mb-2">
                      <svg
                        width="48"
                        height="48"
                        viewBox="0 0 24 24"
                        fill="none"
                        className="mx-auto"
                      >
                        <path
                          d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <polyline
                          points="3.27,6.96 12,12.01 20.73,6.96"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <line
                          x1="12"
                          y1="22.08"
                          x2="12"
                          y2="12"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </div>
                    <p className="text-slate-400 text-sm">{t('toolManagement.mcp.noServers')}</p>
                    <p className="text-slate-400 text-xs mt-1">
                      {t('toolManagement.mcp.noServersHint')}
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="space-y-4">
                      {(() => {
                        const startIndex = (currentPage - 1) * providersPerPage;
                        const endIndex = startIndex + providersPerPage;
                        const currentProviders = providers.slice(startIndex, endIndex);

                        return currentProviders.map(provider => {
                          const connectionLabel =
                            provider.connectionType === 'stdio'
                              ? t('toolManagement.mcp.cliStdio')
                              : t('toolManagement.mcp.httpEndpoint');
                          const locationLabel =
                            provider.connectionType === 'stdio'
                              ? provider.cliConfig?.command ||
                                t('toolManagement.mcp.providerCard.stdioCommandMissing')
                              : provider.url || t('toolManagement.mcp.providerCard.urlMissing');
                          const argsLabel =
                            provider.cliConfig?.args && provider.cliConfig.args.length
                              ? provider.cliConfig.args.join(' ')
                              : undefined;
                          const envEntries =
                            provider.cliConfig?.env && Object.entries(provider.cliConfig.env);

                          return (
                            <div
                              key={provider.id}
                              className="border border-slate-800 rounded-lg p-4"
                            >
                              <div className="flex items-start justify-between">
                                <div className="flex-1">
                                  <div className="flex items-center gap-3 mb-2">
                                    <h4 className="font-medium text-slate-100">{provider.name}</h4>
                                    <span
                                      className={`px-2 py-1 text-xs font-medium rounded-full ${getStatusColor(provider.status)}`}
                                    >
                                      {getStatusLabel(provider.status)}
                                    </span>
                                    <span className="text-xs text-slate-400">
                                      {connectionLabel}
                                    </span>
                                    {provider.tools && provider.tools.length > 0 && (
                                      <span className="text-xs text-slate-400">
                                        {t('toolManagement.mcp.providerCard.toolsCount', {
                                          count: provider.tools.length,
                                        })}
                                      </span>
                                    )}
                                  </div>

                                  <p className="text-sm text-slate-400 mb-2 break-words">
                                    {locationLabel}
                                  </p>

                                  {provider.connectionType === 'stdio' && argsLabel && (
                                    <p className="text-xs text-slate-400 mb-1">
                                      {t('toolManagement.mcp.providerCard.argumentsLabel')}:{' '}
                                      {argsLabel}
                                    </p>
                                  )}

                                  {provider.connectionType === 'stdio' &&
                                    provider.cliConfig?.projectPath && (
                                      <p className="text-xs text-slate-400 mb-1">
                                        {t('toolManagement.mcp.providerCard.workingDirectoryLabel')}
                                        : {provider.cliConfig.projectPath}
                                      </p>
                                    )}

                                  {provider.connectionType === 'stdio' &&
                                    envEntries &&
                                    envEntries.length > 0 && (
                                      <div className="text-xs text-slate-400 mb-1">
                                        <p>
                                          {t('toolManagement.mcp.providerCard.environmentLabel')}:
                                        </p>
                                        <pre className="mt-1 whitespace-pre-wrap break-words bg-slate-900/40 rounded-md px-2 py-1">
                                          {envEntries
                                            .map(([key, value]) => `${key}=${value}`)
                                            .join('\n')}
                                        </pre>
                                      </div>
                                    )}

                                  {provider.description && (
                                    <p className="text-sm text-slate-400 mb-2">
                                      {provider.description}
                                    </p>
                                  )}

                                  {provider.tools && provider.tools.length > 0 && (
                                    <div className="text-sm text-slate-400">
                                      <strong className="font-medium">
                                        {t('toolManagement.mcp.providerCard.toolsLabel')}:
                                      </strong>{' '}
                                      {provider.tools
                                        .map(tool => (tool as any).displayName || tool.name)
                                        .join(', ')}
                                    </div>
                                  )}

                                  {provider.source && (
                                    <p className="text-xs text-slate-400 mt-2">
                                      {t('toolManagement.mcp.providerCard.sourceLabel')}:{' '}
                                      {provider.source}
                                    </p>
                                  )}

                                  {provider.errorMessage && (
                                    <p className="text-sm text-red-600 dark:text-red-400 mb-2">
                                      {t('toolManagement.mcp.providerCard.errorLabel')}:{' '}
                                      {provider.errorMessage}
                                    </p>
                                  )}

                                  {provider.lastConnected && (
                                    <p className="text-xs text-slate-400">
                                      {t('toolManagement.mcp.providerCard.lastConnectedLabel')}:{' '}
                                      {new Date(provider.lastConnected).toLocaleString()}
                                    </p>
                                  )}
                                </div>

                                <div className="flex items-center gap-2 ml-4">
                                  {provider.requiresAuth && provider.status === 'disconnected' && (
                                    <button
                                      onClick={() => handleInitiateOAuth(provider.id)}
                                      className="px-3 py-1 text-xs font-medium text-sky-600 dark:text-sky-400 hover:text-sky-800 dark:hover:text-sky-300 bg-sky-100 dark:bg-sky-900/20 hover:bg-sky-200 dark:hover:bg-sky-900/40 rounded-md transition-colors"
                                    >
                                      {t('toolManagement.mcp.authenticate')}
                                    </button>
                                  )}

                                  {provider.status === 'disconnected' && (
                                    <button
                                      onClick={() => handleReconnect(provider.id)}
                                      className="px-3 py-1 text-xs font-medium text-green-600 dark:text-green-400 hover:text-green-800 dark:hover:text-green-300 bg-green-100 dark:bg-green-900/20 hover:bg-green-200 dark:hover:bg-green-900/40 rounded-md transition-colors"
                                    >
                                      {t('toolManagement.mcp.reconnect')}
                                    </button>
                                  )}

                                  <button
                                    onClick={() => handleTestConnection(provider.id)}
                                    className="px-3 py-1 text-xs font-medium text-slate-400 hover:text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors"
                                  >
                                    {t('toolManagement.mcp.test')}
                                  </button>

                                  <button
                                    onClick={() => handleRemoveProvider(provider.id)}
                                    className="px-3 py-1 text-xs font-medium text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-300 bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/40 rounded-md transition-colors"
                                  >
                                    {t('common.action.remove')}
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        });
                      })()}
                    </div>

                    {/* Pagination */}
                    {providers.length > providersPerPage && (
                      <div className="flex items-center justify-center gap-2 mt-6">
                        <button
                          onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                          disabled={currentPage === 1}
                          className="px-3 py-1 text-sm font-medium text-slate-400 hover:text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {t('toolManagement.mcp.previous')}
                        </button>

                        <span className="px-3 py-1 text-sm text-slate-400">
                          {t('toolManagement.mcp.pageOf', {
                            current: currentPage,
                            total: Math.ceil(providers.length / providersPerPage),
                          })}
                        </span>

                        <button
                          onClick={() =>
                            setCurrentPage(prev =>
                              Math.min(prev + 1, Math.ceil(providers.length / providersPerPage))
                            )
                          }
                          disabled={currentPage === Math.ceil(providers.length / providersPerPage)}
                          className="px-3 py-1 text-sm font-medium text-slate-400 hover:text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {t('toolManagement.mcp.next')}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-slate-800 px-6 py-4 flex-shrink-0">
          <div className="flex items-center justify-between">
            <p className="text-xs text-slate-400">{t('toolManagement.mcp.footerHint')}</p>
            <div className="flex items-center gap-3">
              {!showAddForm && (
                <GradientButton onClick={openAddForm} variant="primary-light" className="px-4 py-2">
                  + {t('toolManagement.mcp.addServer')}
                </GradientButton>
              )}
              <button
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-slate-400 hover:text-slate-100 transition-colors"
              >
                {t('common.action.close')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
