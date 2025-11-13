import { useEffect, useState } from 'react';
import ReactDOM from 'react-dom';

import { GradientButton } from '../../components/GradientButton';
import { useApi } from '../../hooks/useApi';

interface MCPServerConfig {
  id: string;
  name: string;
  url?: string;
  description?: string;
  version?: string;
  requiresAuth: boolean;
  authType?: 'oauth' | 'api_key' | 'basic' | 'none';
  authConfig?: {
    clientId?: string;
    clientSecret?: string;
    authUrl?: string;
    tokenUrl?: string;
    scopes?: string[];
  };
  status: 'connected' | 'disconnected' | 'error' | 'authenticating';
  lastConnected?: Date;
  errorMessage?: string;
  capabilities?: string[];
  tools?: MCPTool[];
  connectionType?: 'http' | 'sse' | 'streamable-http' | 'stdio';
  cliConfig?: {
    provider?: 'codex' | 'claude';
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    projectPath?: string;
  };
  source?: string;
}

interface MCPTool {
  id: string;
  name: string;
  description: string;
  shortDescription: string;
  categories: string[];
  providerId: string;
  inputSchema?: any;
  outputSchema?: any;
  requiresAuth?: boolean;
}

interface MCPProviderStatus {
  total: number;
  connected: number;
  disconnected: number;
  errors: number;
  authenticating: number;
}

interface ToolProvidersModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ToolProvidersModal({ isOpen, onClose }: ToolProvidersModalProps) {
  const { call } = useApi();
  const [providers, setProviders] = useState<MCPServerConfig[]>([]);
  const [status, setStatus] = useState<MCPProviderStatus | null>(null);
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
      const response = await call({
        method: 'GET',
        path: '/tool-providers',
      });

      console.log('📋 [ToolProvidersModal] Provider response:', {
        success: response.success,
        providerCount: response.providers?.length || 0,
        providers: response.providers?.map((p: any) => ({
          id: p.id,
          name: p.name,
          status: p.status,
          toolCount: p.tools?.length || 0,
        })),
      });

      if (response.success) {
        setProviders(response.providers);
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
      const response = await call({
        method: 'GET',
        path: '/tool-providers/status/summary',
      });

      console.log('📊 [ToolProvidersModal] Status response:', {
        success: response.success,
        summary: response.summary,
      });

      if (response.success) {
        setStatus(response.summary);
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
      alert('Please provide a name for the MCP server.');
      return;
    }

    if (connectionType === 'http' && !trimmedUrl) {
      alert('Please provide the server URL.');
      return;
    }

    if (connectionType === 'stdio' && !trimmedCommand) {
      alert('Please provide the CLI command used to launch the MCP server.');
      return;
    }

    setIsAdding(true);
    try {
      const payload: any = {
        name: baseName,
        description: newProvider.description.trim() || undefined,
        connectionType,
      };

      if (connectionType === 'stdio') {
        const cliArgs = parseArgsInput(newProvider.args);
        const cliEnv = parseEnvInput(newProvider.env);
        const projectPath = newProvider.projectPath.trim();

        payload.cliConfig = {
          provider: newProvider.cliProvider,
          command: trimmedCommand,
          ...(cliArgs.length ? { args: cliArgs } : {}),
          ...(cliEnv ? { env: cliEnv } : {}),
          ...(projectPath ? { projectPath } : {}),
        };
      } else {
        payload.url = trimmedUrl;
      }

      const response = await call({
        method: 'POST',
        path: '/tool-providers',
        body: payload,
      });

      if (response.success) {
        setNewProvider(createEmptyProviderState());
        setShowAddForm(false);
        await loadProviders();
        await loadStatus();
      } else {
        alert(response.error || 'Failed to add provider.');
      }
    } catch (error) {
      console.error('Failed to add provider:', error);
      alert('Failed to add provider. Please try again.');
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
    if (
      !confirm(
        'Are you sure you want to remove this MCP server? This will disconnect all tools from this provider.'
      )
    ) {
      return;
    }

    try {
      setLoading(true);
      await call({
        method: 'DELETE',
        path: '/tool-providers/:providerId',
        params: { providerId },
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
      const response = await call({
        method: 'POST',
        path: '/tool-providers/:providerId/oauth',
        params: { providerId },
      });

      if (response.success && response.authUrl) {
        // Open OAuth URL in browser
        window.open(response.authUrl, '_blank');
      }
    } catch (error) {
      console.error('Failed to initiate OAuth:', error);
    }
  };

  const handleTestConnection = async (providerId: string) => {
    try {
      setLoading(true);
      await call({
        method: 'GET',
        path: '/tool-providers/:providerId/status',
        params: { providerId },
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
      await call({
        method: 'POST',
        path: '/tool-providers/:providerId/reconnect',
        params: { providerId },
      });

      await loadProviders();
      await loadStatus();
    } catch (error) {
      console.error('Failed to reconnect:', error);
      alert('Failed to reconnect. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'connected':
        return 'text-green-600 dark:text-green-400 bg-green-100 dark:bg-green-900/20';
      case 'disconnected':
        return 'text-gray-600 dark:text-gray-400 bg-gray-100 dark:bg-gray-900/20';
      case 'error':
        return 'text-red-600 dark:text-red-400 bg-red-100 dark:bg-red-900/20';
      case 'authenticating':
        return 'text-yellow-600 dark:text-yellow-400 bg-yellow-100 dark:bg-yellow-900/20';
      default:
        return 'text-gray-600 dark:text-gray-400 bg-gray-100 dark:bg-gray-900/20';
    }
  };

  if (!isOpen) return null;

  return ReactDOM.createPortal(
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-[800px] max-w-[95vw] max-h-[90vh] overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="relative p-6 border-b border-neutral-200 dark:border-neutral-700 flex-shrink-0">
          <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
            MCP Tool Providers
          </h2>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mt-1">
            Manage external MCP servers and their tools
          </p>

          {status && (
            <div className="flex items-center gap-4 mt-3 text-xs">
              <span className="text-neutral-600 dark:text-neutral-400">Total: {status.total}</span>
              <span className="text-green-600 dark:text-green-400">
                Connected: {status.connected}
              </span>
              <span className="text-gray-600 dark:text-gray-400">
                Disconnected: {status.disconnected}
              </span>
              {status.errors > 0 && (
                <span className="text-red-600 dark:text-red-400">Errors: {status.errors}</span>
              )}
            </div>
          )}

          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-2 rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
            aria-label="Close"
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
        <div className="flex-1 overflow-y-auto bg-gray-100 dark:bg-neutral-800">
          {loading && (
            <div className="p-6 text-center">
              <div className="inline-block animate-spin rounded-full h-6 w-6 border-b-2 border-sky-500"></div>
              <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">Loading...</p>
            </div>
          )}

          {!loading && (
            <>
              {/* Add Provider Section */}
              {showAddForm && (
                <div className="p-6 border-b border-neutral-200 dark:border-neutral-700">
                  <h3 className="text-md font-medium text-neutral-900 dark:text-neutral-100 mb-4">
                    Add MCP Server
                  </h3>

                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                        Connection Type
                      </label>
                      <div className="flex gap-3">
                        <label
                          className={`flex items-center gap-2 px-3 py-2 rounded-lg border ${isHttpConnection ? 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-300' : 'border-neutral-300 dark:border-neutral-600 text-neutral-600 dark:text-neutral-300'}`}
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
                          <span className="text-sm">HTTP(S) Endpoint</span>
                        </label>
                        <label
                          className={`flex items-center gap-2 px-3 py-2 rounded-lg border ${isStdioConnection ? 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-300' : 'border-neutral-300 dark:border-neutral-600 text-neutral-600 dark:text-neutral-300'}`}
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
                          <span className="text-sm">CLI (STDIO)</span>
                        </label>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-1">
                          Name
                        </label>
                        <input
                          type="text"
                          value={newProvider.name}
                          onChange={e =>
                            setNewProvider(prev => ({ ...prev, name: e.target.value }))
                          }
                          className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                          placeholder="Provider name"
                        />
                      </div>

                      {isHttpConnection && (
                        <div>
                          <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-1">
                            Server URL
                          </label>
                          <input
                            type="url"
                            value={newProvider.url}
                            onChange={e =>
                              setNewProvider(prev => ({ ...prev, url: e.target.value }))
                            }
                            className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                            placeholder="https://example.com/mcp"
                          />
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-1">
                        Description
                      </label>
                      <input
                        type="text"
                        value={newProvider.description}
                        onChange={e =>
                          setNewProvider(prev => ({ ...prev, description: e.target.value }))
                        }
                        className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                        placeholder="Optional description"
                      />
                    </div>

                    {isStdioConnection && (
                      <div className="space-y-4">
                        <div>
                          <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-1">
                            CLI Command
                          </label>
                          <input
                            type="text"
                            value={newProvider.command}
                            onChange={e =>
                              setNewProvider(prev => ({ ...prev, command: e.target.value }))
                            }
                            className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                            placeholder="e.g. node ~/.mcp/my-server.js"
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-1">
                              Arguments
                            </label>
                            <input
                              type="text"
                              value={newProvider.args}
                              onChange={e =>
                                setNewProvider(prev => ({ ...prev, args: e.target.value }))
                              }
                              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                              placeholder="Optional. JSON array or space-separated list"
                            />
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-1">
                              Working Directory
                            </label>
                            <input
                              type="text"
                              value={newProvider.projectPath}
                              onChange={e =>
                                setNewProvider(prev => ({ ...prev, projectPath: e.target.value }))
                              }
                              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                              placeholder="Optional. Folder to set before launching"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-1">
                            Environment Variables
                          </label>
                          <textarea
                            value={newProvider.env}
                            onChange={e =>
                              setNewProvider(prev => ({ ...prev, env: e.target.value }))
                            }
                            className="w-full h-24 px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                            placeholder="KEY=value (one per line) or JSON object"
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-1">
                              CLI Provider
                            </label>
                            <select
                              value={newProvider.cliProvider}
                              onChange={e =>
                                setNewProvider(prev => ({
                                  ...prev,
                                  cliProvider: e.target.value as 'codex' | 'claude',
                                }))
                              }
                              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                            >
                              <option value="codex">Codex CLI</option>
                              <option value="claude">Claude Code CLI</option>
                            </select>
                          </div>
                        </div>

                        <p className="text-xs text-neutral-500 dark:text-neutral-500">
                          The command will be launched via STDIO when tools run. Provide any
                          arguments and environment variables required to start your MCP server.
                        </p>
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-3">
                      <button
                        onClick={closeAddForm}
                        className="px-4 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors"
                      >
                        Cancel
                      </button>
                      <GradientButton
                        onClick={handleAddProvider}
                        disabled={isAddDisabled}
                        variant="primary-light"
                        className="px-4 py-2"
                      >
                        {isAdding ? 'Connecting...' : 'Add Server'}
                      </GradientButton>
                    </div>
                  </div>
                </div>
              )}

              {/* Providers List */}
              <div className="p-6">
                {providers.length === 0 ? (
                  <div className="text-center py-8">
                    <div className="text-neutral-400 dark:text-neutral-500 mb-2">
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
                    <p className="text-neutral-600 dark:text-neutral-400 text-sm">
                      No MCP servers configured
                    </p>
                    <p className="text-neutral-500 dark:text-neutral-500 text-xs mt-1">
                      Add external tool providers to extend functionality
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
                            provider.connectionType === 'stdio' ? 'CLI (STDIO)' : 'HTTP(S)';
                          const locationLabel =
                            provider.connectionType === 'stdio'
                              ? provider.cliConfig?.command || 'STDIO command not provided'
                              : provider.url || 'URL not provided';
                          const argsLabel =
                            provider.cliConfig?.args && provider.cliConfig.args.length
                              ? provider.cliConfig.args.join(' ')
                              : undefined;
                          const envEntries =
                            provider.cliConfig?.env && Object.entries(provider.cliConfig.env);

                          return (
                            <div
                              key={provider.id}
                              className="border border-neutral-200 dark:border-neutral-700 rounded-lg p-4"
                            >
                              <div className="flex items-start justify-between">
                                <div className="flex-1">
                                  <div className="flex items-center gap-3 mb-2">
                                    <h4 className="font-medium text-neutral-900 dark:text-neutral-100">
                                      {provider.name}
                                    </h4>
                                    <span
                                      className={`px-2 py-1 text-xs font-medium rounded-full ${getStatusColor(provider.status)}`}
                                    >
                                      {provider.status}
                                    </span>
                                    <span className="text-xs text-neutral-500 dark:text-neutral-400">
                                      {connectionLabel}
                                    </span>
                                    {provider.tools && provider.tools.length > 0 && (
                                      <span className="text-xs text-neutral-500 dark:text-neutral-400">
                                        {provider.tools.length} tools
                                      </span>
                                    )}
                                  </div>

                                  <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-2 break-words">
                                    {locationLabel}
                                  </p>

                                  {provider.connectionType === 'stdio' && argsLabel && (
                                    <p className="text-xs text-neutral-500 dark:text-neutral-500 mb-1">
                                      Arguments: {argsLabel}
                                    </p>
                                  )}

                                  {provider.connectionType === 'stdio' &&
                                    provider.cliConfig?.projectPath && (
                                      <p className="text-xs text-neutral-500 dark:text-neutral-500 mb-1">
                                        Working Directory: {provider.cliConfig.projectPath}
                                      </p>
                                    )}

                                  {provider.connectionType === 'stdio' &&
                                    envEntries &&
                                    envEntries.length > 0 && (
                                      <div className="text-xs text-neutral-500 dark:text-neutral-500 mb-1">
                                        <p>Environment:</p>
                                        <pre className="mt-1 whitespace-pre-wrap break-words bg-neutral-900/5 dark:bg-neutral-700/40 rounded-md px-2 py-1">
                                          {envEntries
                                            .map(([key, value]) => `${key}=${value}`)
                                            .join('\n')}
                                        </pre>
                                      </div>
                                    )}

                                  {provider.description && (
                                    <p className="text-sm text-neutral-500 dark:text-neutral-500 mb-2">
                                      {provider.description}
                                    </p>
                                  )}

                                  {provider.tools && provider.tools.length > 0 && (
                                    <div className="text-sm text-neutral-600 dark:text-neutral-400">
                                      <strong className="font-medium">Tools:</strong>{' '}
                                      {provider.tools
                                        .map(tool => (tool as any).displayName || tool.name)
                                        .join(', ')}
                                    </div>
                                  )}

                                  {provider.source && (
                                    <p className="text-xs text-neutral-500 dark:text-neutral-500 mt-2">
                                      Source: {provider.source}
                                    </p>
                                  )}

                                  {provider.errorMessage && (
                                    <p className="text-sm text-red-600 dark:text-red-400 mb-2">
                                      Error: {provider.errorMessage}
                                    </p>
                                  )}

                                  {provider.lastConnected && (
                                    <p className="text-xs text-neutral-500 dark:text-neutral-500">
                                      Last connected:{' '}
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
                                      Authenticate
                                    </button>
                                  )}

                                  {provider.status === 'disconnected' && (
                                    <button
                                      onClick={() => handleReconnect(provider.id)}
                                      className="px-3 py-1 text-xs font-medium text-green-600 dark:text-green-400 hover:text-green-800 dark:hover:text-green-300 bg-green-100 dark:bg-green-900/20 hover:bg-green-200 dark:hover:bg-green-900/40 rounded-md transition-colors"
                                    >
                                      Reconnect
                                    </button>
                                  )}

                                  <button
                                    onClick={() => handleTestConnection(provider.id)}
                                    className="px-3 py-1 text-xs font-medium text-neutral-600 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-md transition-colors"
                                  >
                                    Test
                                  </button>

                                  <button
                                    onClick={() => handleRemoveProvider(provider.id)}
                                    className="px-3 py-1 text-xs font-medium text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-300 bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/40 rounded-md transition-colors"
                                  >
                                    Remove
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
                          className="px-3 py-1 text-sm font-medium text-neutral-600 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Previous
                        </button>

                        <span className="px-3 py-1 text-sm text-neutral-600 dark:text-neutral-400">
                          Page {currentPage} of {Math.ceil(providers.length / providersPerPage)}
                        </span>

                        <button
                          onClick={() =>
                            setCurrentPage(prev =>
                              Math.min(prev + 1, Math.ceil(providers.length / providersPerPage))
                            )
                          }
                          disabled={currentPage === Math.ceil(providers.length / providersPerPage)}
                          className="px-3 py-1 text-sm font-medium text-neutral-600 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Next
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
        <div className="border-t border-neutral-200 dark:border-neutral-700 px-6 py-4 flex-shrink-0">
          <div className="flex items-center justify-between">
            <p className="text-xs text-neutral-500 dark:text-neutral-500">
              MCP servers provide external tools and capabilities
            </p>
            <div className="flex items-center gap-3">
              {!showAddForm && (
                <GradientButton onClick={openAddForm} variant="primary-light" className="px-4 py-2">
                  + Add MCP Server
                </GradientButton>
              )}
              <button
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
