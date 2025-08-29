import React, { useState, useEffect, useMemo } from 'react';
import { Settings as SettingsIcon, Globe, Key, TestTube, Trash2, RefreshCw, Save, AlertCircle, Zap, Shield, Eye, EyeOff, Download, CheckCircle, Info } from 'lucide-react';
import { View, useChatStore } from '../stores/chatStore';
import { PageLayout } from '../components/PageLayout';
import { Tabs } from '../components/Tabs';
import { getModelsForProvider, getModelById } from '../config/models';

interface SettingsPageProps {
  onNavigate: (view: View) => void;
}

interface OAuthConnection {
  id: string;
  providerId: string;
  providerName: string;
  createdAt: string;
  updatedAt: string;
  userId: string;
  scopes?: string[];
  demo?: boolean;
}

interface OAuthConfig {
  google?: { clientId: string; };
  microsoft?: { clientId: string; };
}

interface ModelConfig {
  openai?: { apiKey: string; enabled: boolean; models: string[]; params?: any };
  anthropic?: { apiKey: string; enabled: boolean; models: string[]; params?: any };
  grok?: { apiKey: string; enabled: boolean; models: string[]; params?: any };
  gemini?: { apiKey: string; enabled: boolean; models: string[]; params?: any };
  ollama?: { enabled: boolean; models: string[]; endpoint: string; params?: any };
}

export function SettingsPage({ onNavigate }: SettingsPageProps) {
  const [activeTab, setActiveTab] = useState<'oauth' | 'models'>('oauth');
  const [connections, setConnections] = useState<OAuthConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState<string | null>(null);
  const [oauthConfig, setOauthConfig] = useState<OAuthConfig>({});
  const [modelConfig, setModelConfig] = useState<ModelConfig>({});
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [showApiKeys, setShowApiKeys] = useState<{[key: string]: boolean}>({});
  const [selectedProvider, setSelectedProvider] = useState<'openai'|'anthropic'|'ollama'>('ollama');
  const [openaiModel, setOpenaiModel] = useState('gpt-4o-mini');
  const [anthropicModel, setAnthropicModel] = useState('claude-3-5-sonnet');
  const [ollamaParams, setOllamaParams] = useState('{"temperature": 0.2, "top_p": 0.9}');
  const [openaiParams, setOpenaiParams] = useState('{"temperature": 0.2}');
  const [anthropicParams, setAnthropicParams] = useState('{"temperature": 0.2}');
  const [ollamaStatus, setOllamaStatus] = useState<any>(null);
  const [testPrompt, setTestPrompt] = useState('Say hello in one short sentence.');
  const [testOutput, setTestOutput] = useState('');
  const [testRunning, setTestRunning] = useState(false);

  const { provider, selectedModel, setProvider, setSelectedModel } = useChatStore();

  // Friendlier model option lists
  const openaiOptions = useMemo(() => getModelsForProvider('openai'), []);
  const anthropicOptions = useMemo(() => getModelsForProvider('anthropic'), []);
  const ollamaOptions = useMemo(() => getModelsForProvider('ollama'), []);

  // Params JSON validation flags
  const [openaiParamsValid, setOpenaiParamsValid] = useState(true);
  const [anthropicParamsValid, setAnthropicParamsValid] = useState(true);
  const [ollamaParamsValid, setOllamaParamsValid] = useState(true);

  useEffect(() => {
    loadConnections();
    loadOAuthConfig();
    loadModelConfig();
    // Initialize active selection from chat store
    if (provider === 'openai' || provider === 'anthropic' || provider === 'ollama') {
      setSelectedProvider(provider);
    }
    if (provider === 'openai' && selectedModel) setOpenaiModel(selectedModel);
    if (provider === 'anthropic' && selectedModel) setAnthropicModel(selectedModel);
  }, []);

  // When switching to Ollama provider, ensure installation and model download
  useEffect(() => {
    const setupOllama = async () => {
      try {
        if (selectedProvider === 'ollama') {
          await ensureOllamaInstalled();
          await downloadOllama(['gemma3:4b']);
        }
      } catch (e) {
        console.error('Ollama setup failed:', e);
      }
    };
    setupOllama();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProvider]);

  const loadConnections = async () => {
    try {
      const response = await fetch('http://localhost:8080/auth/connections/default-user');
      if (response.ok) {
        const data = await response.json();
        setConnections(data.connections || []);
      }
    } catch (error) {
      console.error('Failed to load connections:', error);
    } finally {
      setLoading(false);
    }
  };

  const loadOAuthConfig = async () => {
    try {
      const response = await fetch('http://localhost:8080/api/oauth-config');
      if (response.ok) {
        const data = await response.json();
        setOauthConfig(data);
      }
    } catch (error) {
      console.error('Failed to load OAuth config:', error);
    }
  };

  const loadModelConfig = async () => {
    try {
      const response = await fetch('http://localhost:8080/api/model-config');
      if (response.ok) {
        const data = await response.json();
        setModelConfig(data);
      }
    } catch (error) {
      console.error('Failed to load model config:', error);
    }
  };

  const saveOAuthConfig = async () => {
    setSaveStatus('saving');
    try {
      const response = await fetch('http://localhost:8080/api/update-oauth-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(oauthConfig)
      });

      if (response.ok) {
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 2000);
      } else {
        setSaveStatus('error');
      }
    } catch (error) {
      console.error('Failed to save OAuth config:', error);
      setSaveStatus('error');
    }
  };

  const saveModelConfig = async () => {
    setSaveStatus('saving');
    try {
      const payload: ModelConfig = {
        openai: {
          apiKey: modelConfig.openai?.apiKey || '',
          enabled: selectedProvider === 'openai',
          models: [openaiModel],
          params: safeParseJSON(openaiParams)
        },
        anthropic: {
          apiKey: modelConfig.anthropic?.apiKey || '',
          enabled: selectedProvider === 'anthropic',
          models: [anthropicModel],
          params: safeParseJSON(anthropicParams)
        },
        grok: modelConfig.grok ? { ...modelConfig.grok, enabled: false } : undefined,
        gemini: modelConfig.gemini ? { ...modelConfig.gemini, enabled: false } : undefined,
        ollama: {
          enabled: selectedProvider === 'ollama',
          models: ['gemma3:4b'],
          endpoint: modelConfig.ollama?.endpoint || 'http://localhost:11434',
          params: safeParseJSON(ollamaParams)
        }
      };

      const response = await fetch('http://localhost:8080/api/update-model-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (response.ok) {
        // Update chat provider + model so only one is active
        setProvider(selectedProvider);
        if (selectedProvider === 'openai') setSelectedModel(openaiModel);
        if (selectedProvider === 'anthropic') setSelectedModel(anthropicModel);
        if (selectedProvider === 'ollama') setSelectedModel('gemma3:4b');
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 2000);
      } else {
        setSaveStatus('error');
      }
    } catch (error) {
      console.error('Failed to save model config:', error);
      setSaveStatus('error');
    }
  };

  function safeParseJSON(value: string): any {
    try { return value ? JSON.parse(value) : {}; } catch { return {}; }
  }

  function validateAndSet(setter: (s: string) => void, value: string, setValid: (v: boolean) => void) {
    setter(value);
    try {
      if (value.trim().length === 0) { setValid(true); return; }
      JSON.parse(value);
      setValid(true);
    } catch {
      setValid(false);
    }
  }

  async function runModelTest() {
    try {
      setTestOutput('');
      setTestRunning(true);
      // Replace any existing chat listeners and attach a temporary one
      try { window.electronAPI?.removeChatStreamListener?.(); } catch (e) { void e; }
      const handler = (data: { text: string; done: boolean }) => {
        if (data?.text) setTestOutput(prev => prev + data.text);
        if (data?.done) {
          setTestRunning(false);
          try { window.electronAPI?.removeChatStreamListener?.(); } catch (e) { void e; }
        }
      };
      window.electronAPI?.onChatStream?.(handler);

      const model = selectedProvider === 'openai' ? openaiModel
        : selectedProvider === 'anthropic' ? anthropicModel
        : 'gemma3:4b';

      await window.electronAPI?.chat?.({
        provider: selectedProvider,
        model,
        messages: [{ role: 'user', content: (testPrompt || '').trim() || 'Hello' }]
      });
    } catch (e) {
      setTestRunning(false);
      setTestOutput(`Error: ${String(e)}`);
      try { window.electronAPI?.removeChatStreamListener?.(); } catch (e) { void e; }
    }
  }

  async function refreshOllamaStatus() {
    try {
      const status = await window.electronAPI?.getOllamaStatus?.();
      setOllamaStatus(status);
    } catch (e) {
      setOllamaStatus({ error: String(e) });
    }
  }

  async function ensureOllamaInstalled() {
    try {
      const installed = await window.electronAPI?.checkOllamaInstallation?.();
      if (!installed) {
        await window.electronAPI?.installOllama?.();
      }
      await refreshOllamaStatus();
    } catch (e) {
      console.error('Ollama install check failed', e);
    }
  }

  async function downloadOllama(modelNames: string[]) {
    try {
      await window.electronAPI?.downloadOllamaModels?.(modelNames);
      await refreshOllamaStatus();
    } catch (e) {
      console.error('Ollama download failed', e);
    }
  }

  const handleDisconnect = async (connection: OAuthConnection) => {
    try {
      const response = await fetch('http://localhost:8080/api/revoke-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          provider: connection.providerId, 
          userId: connection.userId 
        })
      });

      if (response.ok) {
        setConnections(prev => prev.filter(c => c.id !== connection.id));
      }
    } catch (error) {
      console.error('Failed to disconnect:', error);
    }
  };

  const testOAuthFlow = async (provider: string) => {
    setTesting(provider);
    try {
      const response = await fetch('http://localhost:8080/api/oauth-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider })
      });

      if (response.ok) {
        const data = await response.json();
        if (data.authUrl) {
          window.electronAPI?.openExternal(data.authUrl);
          setTimeout(() => {
            loadConnections();
          }, 2000);
        }
      }
    } catch (error) {
      console.error('Failed to test OAuth flow:', error);
    } finally {
      setTesting(null);
    }
  };

  const testE2EFlow = async () => {
    setTesting('e2e');
    try {
      const response = await fetch('http://localhost:8080/api/test-e2e', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includeOAuth: true, includeTools: true })
      });

      if (response.ok) {
        const data = await response.json();
        console.log('E2E Test Results:', data);
        alert(`E2E Test completed:\\n- OAuth: ${data.oauth ? '✅' : '❌'}\\n- Tools: ${data.tools ? '✅' : '❌'}\\n- APIs: ${data.apis ? '✅' : '❌'}`);
      }
    } catch (error) {
      console.error('E2E test failed:', error);
      alert('E2E test failed. Check console for details.');
    } finally {
      setTesting(null);
    }
  };

  return (
    <PageLayout title="Settings" Icon={SettingsIcon as any}>
      <Tabs
        items={[{ value: 'oauth', label: 'OAuth & Security' }, { value: 'models', label: 'Models' }]}
        value={activeTab}
        onChange={(v)=>setActiveTab(v as 'oauth'|'models')}
        panels={{
          oauth: (<>
            {/* OAuth Description */}
            <section className="bg-blue-50 dark:bg-blue-900/20 rounded-2xl p-6 border border-blue-200 dark:border-blue-800">
              <div className="flex items-start gap-3">
                <Shield className="text-blue-600 dark:text-blue-400 mt-1" size={24} />
                <div>
                  <h2 className="text-xl font-semibold text-blue-900 dark:text-blue-100 mb-2">Enterprise OAuth Control</h2>
                  <p className="text-blue-800 dark:text-blue-200 leading-relaxed">
                    Enterprise customers can maintain complete control over their OAuth integrations by configuring their own Google and Microsoft Client IDs. 
                    This ensures your organization's authentication flows remain within your security perimeter while leveraging secure PKCE (Proof Key for Code Exchange) 
                    standards that eliminate the need for client secrets in desktop applications.
                  </p>
                </div>
              </div>
            </section>

            {/* OAuth Configuration */}
            <section className="bg-warm-100/50 dark:bg-dark-surface-100/50 rounded-2xl p-6 border border-warm-200 dark:border-dark-surface-300">
              <div className="flex items-center justify-between mb-6">
                <div className="flex items-center gap-3">
                  <Key className="text-warm-600 dark:text-dark-surface-600" size={20} />
                  <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Client ID Configuration</h2>
                </div>
                <button
                  onClick={saveOAuthConfig}
                  disabled={saveStatus === 'saving'}
                  className="flex items-center gap-2 px-4 py-2 bg-accent-yellow hover:bg-accent-yellow/80 text-warm-900 rounded-lg font-medium transition-colors disabled:opacity-50"
                >
                  {saveStatus === 'saving' ? <RefreshCw size={16} className="animate-spin" /> : <Save size={16} />}
                  {saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved!' : 'Save'}
                </button>
              </div>

              <div className="grid md:grid-cols-2 gap-6">
                <div className="space-y-4">
                  <h3 className="font-medium text-warm-800 dark:text-dark-bg-700">Google OAuth (PKCE)</h3>
                  <div>
                    <label className="block text-sm text-warm-600 dark:text-dark-surface-600 mb-2">Client ID</label>
                    <input
                      type="text"
                      value={oauthConfig.google?.clientId || ''}
                      onChange={(e) => setOauthConfig(prev => ({
                        ...prev,
                        google: { clientId: e.target.value }
                      }))}
                      placeholder="Google Client ID"
                      className="w-full px-3 py-2 bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded-lg text-warm-900 dark:text-dark-bg-800 focus:outline-none focus:ring-2 focus:ring-accent-yellow"
                    />
                    <p className="text-xs text-warm-500 dark:text-dark-surface-500 mt-1">
                      Uses PKCE flow - no client secret required
                    </p>
                  </div>
                </div>

                <div className="space-y-4">
                  <h3 className="font-medium text-warm-800 dark:text-dark-bg-700">Microsoft OAuth (Public Client)</h3>
                  <div>
                    <label className="block text-sm text-warm-600 dark:text-dark-surface-600 mb-2">Client ID</label>
                    <input
                      type="text"
                      value={oauthConfig.microsoft?.clientId || ''}
                      onChange={(e) => setOauthConfig(prev => ({
                        ...prev,
                        microsoft: { clientId: e.target.value }
                      }))}
                      placeholder="Microsoft Client ID"
                      className="w-full px-3 py-2 bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded-lg text-warm-900 dark:text-dark-bg-800 focus:outline-none focus:ring-2 focus:ring-accent-yellow"
                    />
                    <p className="text-xs text-warm-500 dark:text-dark-surface-500 mt-1">
                      Uses public client flow - no client secret required
                    </p>
                  </div>
                </div>
              </div>

              {saveStatus === 'error' && (
                <div className="mt-4 flex items-center gap-2 text-red-600 text-sm">
                  <AlertCircle size={16} />
                  Failed to save configuration. Please try again.
                </div>
              )}
            </section>

            {/* Testing Section */}
            <section className="bg-warm-100/50 dark:bg-dark-surface-100/50 rounded-2xl p-6 border border-warm-200 dark:border-dark-surface-300">
              <div className="flex items-center gap-3 mb-6">
                <TestTube className="text-warm-600 dark:text-dark-surface-600" size={20} />
                <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Testing & Validation</h2>
              </div>

              <div className="grid md:grid-cols-3 gap-4">
                <button
                  onClick={() => testOAuthFlow('google')}
                  disabled={testing === 'google'}
                  className="flex flex-col items-center gap-3 p-4 bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded-lg hover:bg-warm-50 dark:hover:bg-dark-surface-200 transition-colors disabled:opacity-50"
                >
                  {testing === 'google' ? (
                    <RefreshCw size={24} className="animate-spin text-accent-yellow" />
                  ) : (
                    <Globe size={24} className="text-blue-500" />
                  )}
                  <div className="text-center">
                    <div className="font-medium text-warm-900 dark:text-dark-bg-800">Test Google OAuth</div>
                    <div className="text-sm text-warm-600 dark:text-dark-surface-600">Verify Google integration</div>
                  </div>
                </button>

                <button
                  onClick={() => testOAuthFlow('microsoft')}
                  disabled={testing === 'microsoft'}
                  className="flex flex-col items-center gap-3 p-4 bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded-lg hover:bg-warm-50 dark:hover:bg-dark-surface-200 transition-colors disabled:opacity-50"
                >
                  {testing === 'microsoft' ? (
                    <RefreshCw size={24} className="animate-spin text-accent-yellow" />
                  ) : (
                    <Globe size={24} className="text-orange-500" />
                  )}
                  <div className="text-center">
                    <div className="font-medium text-warm-900 dark:text-dark-bg-800">Test Microsoft OAuth</div>
                    <div className="text-sm text-warm-600 dark:text-dark-surface-600">Verify Microsoft integration</div>
                  </div>
                </button>

                <button
                  onClick={testE2EFlow}
                  disabled={testing === 'e2e'}
                  className="flex flex-col items-center gap-3 p-4 bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded-lg hover:bg-warm-50 dark:hover:bg-dark-surface-200 transition-colors disabled:opacity-50"
                >
                  {testing === 'e2e' ? (
                    <RefreshCw size={24} className="animate-spin text-accent-yellow" />
                  ) : (
                    <TestTube size={24} className="text-green-500" />
                  )}
                  <div className="text-center">
                    <div className="font-medium text-warm-900 dark:text-dark-bg-800">Full E2E Test</div>
                    <div className="text-sm text-warm-600 dark:text-dark-surface-600">Test complete flow</div>
                  </div>
                </button>
              </div>
            </section>

            {/* Connected Accounts */}
            <section className="bg-warm-100/50 dark:bg-dark-surface-100/50 rounded-2xl p-6 border border-warm-200 dark:border-dark-surface-300">
              <div className="flex items-center gap-3 mb-6">
                <Globe className="text-warm-600 dark:text-dark-surface-600" size={20} />
                <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Connected Accounts</h2>
              </div>

              {loading ? (
                <div className="flex items-center gap-2 text-warm-600 dark:text-dark-surface-600">
                  <RefreshCw size={16} className="animate-spin" />
                  Loading connections...
                </div>
              ) : connections.length === 0 ? (
                <div className="text-center py-8">
                  <Globe className="mx-auto text-warm-400 dark:text-dark-surface-500 mb-3" size={48} />
                  <div className="text-warm-600 dark:text-dark-surface-600">No connected accounts</div>
                  <div className="text-sm text-warm-500 dark:text-dark-surface-500">Use the tools page to connect your accounts</div>
                </div>
              ) : (
                <div className="space-y-4">
                  {connections.map((connection) => (
                    <div
                      key={connection.id}
                      className="flex items-center justify-between p-4 bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded-lg"
                    >
                      <div className="flex items-center gap-3">
                        <div className={`w-3 h-3 rounded-full ${connection.demo ? 'bg-yellow-400' : 'bg-green-400'}`} />
                        <div>
                          <div className="font-medium text-warm-900 dark:text-dark-bg-800">
                            {connection.providerName} {connection.demo && '(Demo)'}
                          </div>
                          <div className="text-sm text-warm-600 dark:text-dark-surface-600">
                            Connected {new Date(connection.createdAt).toLocaleDateString()}
                          </div>
                          {connection.scopes && (
                            <div className="text-xs text-warm-500 dark:text-dark-surface-500">
                              Scopes: {connection.scopes.join(', ')}
                            </div>
                          )}
                        </div>
                      </div>
                      <button
                        onClick={() => handleDisconnect(connection)}
                        className="flex items-center gap-2 px-3 py-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-colors"
                      >
                        <Trash2 size={16} />
                        Disconnect
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>),
          /* removed old models block */
          models_legacy: (<>
            {/* Models Description */}
            <section className="bg-green-50 dark:bg-green-900/20 rounded-2xl p-6 border border-green-200 dark:border-green-800">
              <div className="flex items-start gap-3">
                <Zap className="text-green-600 dark:text-green-400 mt-1" size={24} />
                <div>
                  <h2 className="text-xl font-semibold text-green-900 dark:text-green-100 mb-2">AI Model Configuration</h2>
                  <p className="text-green-800 dark:text-green-200 leading-relaxed">
                    Configure your AI model providers by adding API keys and managing available models. 
                    This centralizes all model access and allows you to control which models are available for chat conversations.
                  </p>
                </div>
              </div>
            </section>

            {/* Model Configuration */}
            <section className="bg-warm-100/50 dark:bg-dark-surface-100/50 rounded-2xl p-6 border border-warm-200 dark:border-dark-surface-300">
              <div className="flex items-center justify-between mb-6">
                <div className="flex items-center gap-3">
                  <Zap className="text-warm-600 dark:text-dark-surface-600" size={20} />
                  <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Model Providers</h2>
                </div>
                <button
                  onClick={saveModelConfig}
                  disabled={saveStatus === 'saving'}
                  className="flex items-center gap-2 px-4 py-2 bg-accent-yellow hover:bg-accent-yellow/80 text-warm-900 rounded-lg font-medium transition-colors disabled:opacity-50"
                >
                  {saveStatus === 'saving' ? <RefreshCw size={16} className="animate-spin" /> : <Save size={16} />}
                  {saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved!' : 'Save'}
                </button>
              </div>

              <div className="space-y-6">
                {/* OpenAI */}
                <div className="border border-warm-200 dark:border-dark-surface-300 rounded-lg p-4">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="font-medium text-warm-800 dark:text-dark-bg-700">OpenAI</h3>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        checked={modelConfig.openai?.enabled || false}
                        onChange={(e) => setModelConfig(prev => ({
                          ...prev,
                          openai: { ...prev.openai, enabled: e.target.checked, apiKey: prev.openai?.apiKey || '', models: prev.openai?.models || [] }
                        }))}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-accent-yellow/30 dark:peer-focus:ring-accent-yellow/30 rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-accent-yellow"></div>
                    </label>
                  </div>
                  {modelConfig.openai?.enabled && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-sm text-warm-600 dark:text-dark-surface-600 mb-2">API Key</label>
                        <div className="relative">
                          <input
                            type={showApiKeys.openai ? "text" : "password"}
                            value={modelConfig.openai?.apiKey || ''}
                            onChange={(e) => setModelConfig(prev => ({
                              ...prev,
                              openai: { ...prev.openai, apiKey: e.target.value, enabled: true, models: prev.openai?.models || [] }
                            }))}
                            placeholder="sk-..."
                            className="w-full px-3 py-2 pr-10 bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded-lg text-warm-900 dark:text-dark-bg-800 focus:outline-none focus:ring-2 focus:ring-accent-yellow"
                          />
                          <button
                            type="button"
                            onClick={() => setShowApiKeys(prev => ({ ...prev, openai: !prev.openai }))}
                            className="absolute inset-y-0 right-0 pr-3 flex items-center"
                          >
                            {showApiKeys.openai ? (
                              <EyeOff size={16} className="text-warm-500 dark:text-dark-surface-500" />
                            ) : (
                              <Eye size={16} className="text-warm-500 dark:text-dark-surface-500" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Anthropic */}
                <div className="border border-warm-200 dark:border-dark-surface-300 rounded-lg p-4">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="font-medium text-warm-800 dark:text-dark-bg-700">Anthropic</h3>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        checked={modelConfig.anthropic?.enabled || false}
                        onChange={(e) => setModelConfig(prev => ({
                          ...prev,
                          anthropic: { ...prev.anthropic, enabled: e.target.checked, apiKey: prev.anthropic?.apiKey || '', models: prev.anthropic?.models || [] }
                        }))}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-accent-yellow/30 dark:peer-focus:ring-accent-yellow/30 rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-accent-yellow"></div>
                    </label>
                  </div>
                  {modelConfig.anthropic?.enabled && (
                    <div>
                      <label className="block text-sm text-warm-600 dark:text-dark-surface-600 mb-2">API Key</label>
                      <div className="relative">
                        <input
                          type={showApiKeys.anthropic ? "text" : "password"}
                          value={modelConfig.anthropic?.apiKey || ''}
                          onChange={(e) => setModelConfig(prev => ({
                            ...prev,
                            anthropic: { ...prev.anthropic, apiKey: e.target.value, enabled: true, models: prev.anthropic?.models || [] }
                          }))}
                          placeholder="sk-ant-..."
                          className="w-full px-3 py-2 pr-10 bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded-lg text-warm-900 dark:text-dark-bg-800 focus:outline-none focus:ring-2 focus:ring-accent-yellow"
                        />
                        <button
                          type="button"
                          onClick={() => setShowApiKeys(prev => ({ ...prev, anthropic: !prev.anthropic }))}
                          className="absolute inset-y-0 right-0 pr-3 flex items-center"
                        >
                          {showApiKeys.anthropic ? (
                            <EyeOff size={16} className="text-warm-500 dark:text-dark-surface-500" />
                          ) : (
                            <Eye size={16} className="text-warm-500 dark:text-dark-surface-500" />
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Similar blocks for Grok, Gemini, and Ollama would follow... */}
                {/* For brevity, I'm showing just the key ones */}

                {/* Ollama */}
                <div className="border border-warm-200 dark:border-dark-surface-300 rounded-lg p-4">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="font-medium text-warm-800 dark:text-dark-bg-700">Ollama (Local)</h3>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        checked={modelConfig.ollama?.enabled || false}
                        onChange={(e) => setModelConfig(prev => ({
                          ...prev,
                          ollama: { ...prev.ollama, enabled: e.target.checked, endpoint: prev.ollama?.endpoint || 'http://localhost:11434', models: prev.ollama?.models || [] }
                        }))}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-accent-yellow/30 dark:peer-focus:ring-accent-yellow/30 rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-accent-yellow"></div>
                    </label>
                  </div>
                  {modelConfig.ollama?.enabled && (
                    <div>
                      <label className="block text-sm text-warm-600 dark:text-dark-surface-600 mb-2">Endpoint</label>
                      <input
                        type="text"
                        value={modelConfig.ollama?.endpoint || ''}
                        onChange={(e) => setModelConfig(prev => ({
                          ...prev,
                          ollama: { ...prev.ollama, endpoint: e.target.value, enabled: true, models: prev.ollama?.models || [] }
                        }))}
                        placeholder="http://localhost:11434"
                        className="w-full px-3 py-2 bg-white dark:bg-dark-surface-100 border border-warm-300 dark:border-dark-surface-400 rounded-lg text-warm-900 dark:text-dark-bg-800 focus:outline-none focus:ring-2 focus:ring-accent-yellow"
                      />
                    </div>
                  )}
                </div>
              </div>

              {saveStatus === 'error' && (
                <div className="mt-4 flex items-center gap-2 text-red-600 text-sm">
                  <AlertCircle size={16} />
                  Failed to save model configuration. Please try again.
                </div>
              )}
            </section>
          </>),
          models: (
            <section className="rounded-2xl p-5 border border-warm-200 dark:border-dark-surface-300 bg-white dark:bg-dark-surface-100">
              <h3 className="text-sm font-semibold text-warm-900 dark:text-dark-bg-800 mb-2">Provider</h3>

              <div className="grid md:grid-cols-[260px_1fr] gap-6">
                <div>
                  <div className="inline-flex rounded-lg overflow-hidden border border-warm-300 dark:border-dark-surface-400">
                    <button onClick={()=>setSelectedProvider('openai')} className={`px-3 py-2 text-sm ${selectedProvider==='openai'?'bg-accent-yellow text-warm-900':'bg-warm-100 dark:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-600'}`}>OpenAI</button>
                    <button onClick={()=>setSelectedProvider('anthropic')} className={`px-3 py-2 text-sm border-l border-warm-300 dark:border-dark-surface-400 ${selectedProvider==='anthropic'?'bg-accent-yellow text-warm-900':'bg-warm-100 dark:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-600'}`}>Anthropic</button>
                    <button onClick={()=>setSelectedProvider('ollama')} className={`px-3 py-2 text-sm border-l border-warm-300 dark:border-dark-surface-400 ${selectedProvider==='ollama'?'bg-accent-yellow text-warm-900':'bg-warm-100 dark:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-600'}`}>Ollama</button>
                  </div>
                  <p className="mt-3 text-xs text-warm-600 dark:text-dark-surface-600">Choose one active provider for chat.</p>
                </div>

                <div>
                  <h3 className="text-sm font-semibold text-warm-900 dark:text-dark-bg-800 mb-2">Configuration</h3>
                  {selectedProvider==='openai' && (
                    <div className="space-y-3">
                      <div className="text-sm font-medium text-warm-900 dark:text-dark-bg-800">OpenAI</div>
                      <div className="text-xs text-warm-600 dark:text-dark-surface-600">Use your OpenAI API key and pick a model.</div>
                      <div>
                        <label className="block text-xs text-warm-600 dark:text-dark-surface-600 mb-1">API Key</label>
                        <div className="relative">
                          <input type={showApiKeys.openai?'text':'password'} value={modelConfig.openai?.apiKey || ''} onChange={(e)=>setModelConfig(prev=>({...prev,openai:{...prev.openai, apiKey:e.target.value, enabled:true, models:[openaiModel]}}))} placeholder="sk-..." className="w-full px-3 py-2 pr-10 rounded-lg border border-warm-300 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100"/>
                          <button type="button" onClick={()=>setShowApiKeys(prev=>({...prev, openai: !prev.openai}))} className="absolute inset-y-0 right-0 pr-3 flex items-center">{showApiKeys.openai ? <EyeOff size={14}/> : <Eye size={14}/>}</button>
                        </div>
                      </div>
                      <div className="space-y-3">
                        <div>
                          <label className="block text-xs text-warm-600 dark:text-dark-surface-600 mb-1">Model</label>
                          <select value={openaiModel} onChange={e=>setOpenaiModel(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-warm-300 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100">
                            {openaiOptions.map(m => (
                              <option key={m.id} value={m.id}>{m.name} • {m.pricing?.input} in / {m.pricing?.output} out</option>
                            ))}
                          </select>
                          <div className="mt-2 flex gap-2 text-xs">
                            <button onClick={()=>setOpenaiModel('gpt-4o-mini')} className="px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400">Recommended</button>
                            <button onClick={()=>setOpenaiModel('gpt-3.5-turbo')} className="px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400">Cheapest</button>
                            <button onClick={()=>setOpenaiModel('gpt-4o')} className="px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400">Most capable</button>
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs text-warm-600 dark:text-dark-surface-600 mb-1">Params (JSON)</label>
                          <textarea value={openaiParams} onChange={e=>validateAndSet(setOpenaiParams, e.target.value, setOpenaiParamsValid)} className={`w-full h-20 px-3 py-2 rounded-lg border ${openaiParamsValid? 'border-warm-300 dark:border-dark-surface-400':'border-red-500'} bg-white dark:bg-dark-surface-100 font-mono text-xs`}/>
                          {!openaiParamsValid && <div className="mt-1 text-xs text-red-600">Invalid JSON</div>}
                        </div>
                      </div>
                    </div>
                  )}

                  {selectedProvider==='anthropic' && (
                    <div className="space-y-3">
                      <div className="text-sm font-medium text-warm-900 dark:text-dark-bg-800">Anthropic</div>
                      <div className="text-xs text-warm-600 dark:text-dark-surface-600">Enter your Anthropic key and pick a Claude model.</div>
                      <div>
                        <label className="block text-xs text-warm-600 dark:text-dark-surface-600 mb-1">API Key</label>
                        <div className="relative">
                          <input type={showApiKeys.anthropic?'text':'password'} value={modelConfig.anthropic?.apiKey || ''} onChange={(e)=>setModelConfig(prev=>({...prev,anthropic:{...prev.anthropic, apiKey:e.target.value, enabled:true, models:[anthropicModel]}}))} placeholder="sk-ant-..." className="w-full px-3 py-2 pr-10 rounded-lg border border-warm-300 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100"/>
                          <button type="button" onClick={()=>setShowApiKeys(prev=>({...prev, anthropic: !prev.anthropic}))} className="absolute inset-y-0 right-0 pr-3 flex items-center">{showApiKeys.anthropic ? <EyeOff size={14}/> : <Eye size={14}/>}</button>
                        </div>
                      </div>
                      <div className="space-y-3">
                        <div>
                          <label className="block text-xs text-warm-600 dark:text-dark-surface-600 mb-1">Model</label>
                          <select value={anthropicModel} onChange={e=>setAnthropicModel(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-warm-300 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100">
                            {anthropicOptions.map(m => (
                              <option key={m.id} value={m.id}>{m.name} • {m.pricing?.input} in / {m.pricing?.output} out</option>
                            ))}
                          </select>
                          <div className="mt-2 flex gap-2 text-xs">
                            <button onClick={()=>setAnthropicModel('claude-3-5-sonnet')} className="px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400">Recommended</button>
                            <button onClick={()=>setAnthropicModel('claude-3-5-haiku')} className="px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400">Fastest</button>
                            <button onClick={()=>setAnthropicModel('claude-3-opus')} className="px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400">Most capable</button>
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs text-warm-600 dark:text-dark-surface-600 mb-1">Params (JSON)</label>
                          <textarea value={anthropicParams} onChange={e=>validateAndSet(setAnthropicParams, e.target.value, setAnthropicParamsValid)} className={`w-full h-20 px-3 py-2 rounded-lg border ${anthropicParamsValid? 'border-warm-300 dark:border-dark-surface-400':'border-red-500'} bg-white dark:bg-dark-surface-100 font-mono text-xs`}/>
                          {!anthropicParamsValid && <div className="mt-1 text-xs text-red-600">Invalid JSON</div>}
                        </div>
                      </div>
                    </div>
                  )}

                  {selectedProvider==='ollama' && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="text-sm font-medium text-warm-900 dark:text-dark-bg-800">Ollama (Local)</div>
                        <button onClick={refreshOllamaStatus} className="text-xs inline-flex items-center gap-1 px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400"><RefreshCw size={12}/> Refresh</button>
                      </div>
                      <div className="text-xs text-warm-600 dark:text-dark-surface-600">Runs locally via Ollama. Download a small model to get started fast.</div>
                      <div className="space-y-3">
                        <div>
                          <label className="block text-xs text-warm-600 dark:text-dark-surface-600 mb-1">Model</label>
                          <select value={'gemma3:4b'} onChange={()=>{}} className="w-full px-3 py-2 rounded-lg border border-warm-300 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100">
                            {ollamaOptions.map(m => (
                              <option key={m.id} value={m.id}>{m.name}</option>
                            ))}
                          </select>
                          <div className="mt-2 flex gap-2 text-xs">
                            <button onClick={()=>downloadOllama(['gemma3:270m'])} className="px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400">Small (fast)</button>
                            <button onClick={()=>downloadOllama(['gemma3:4b'])} className="px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400">Recommended</button>
                            <button onClick={()=>downloadOllama(['llama3.2:8b'])} className="px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400">Larger</button>
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs text-warm-600 dark:text-dark-surface-600 mb-1">Endpoint</label>
                          <input type="text" value={modelConfig.ollama?.endpoint || 'http://localhost:11434'} onChange={(e)=>setModelConfig(prev=>({...prev, ollama:{...prev.ollama, endpoint:e.target.value, enabled:true, models:['gemma3:4b']}}))} className="w-full px-3 py-2 rounded-lg border border-warm-300 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100"/>
                          <div className="mt-2">
                            <label className="block text-xs text-warm-600 dark:text-dark-surface-600 mb-1">Params (JSON)</label>
                            <textarea value={ollamaParams} onChange={e=>validateAndSet(setOllamaParams, e.target.value, setOllamaParamsValid)} className={`w-full h-20 px-3 py-2 rounded-lg border ${ollamaParamsValid? 'border-warm-300 dark:border-dark-surface-400':'border-red-500'} bg-white dark:bg-dark-surface-100 font-mono text-xs`}/>
                            {!ollamaParamsValid && <div className="mt-1 text-xs text-red-600">Invalid JSON</div>}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          {ollamaStatus?.error ? (
                            <AlertCircle className="text-red-600" size={14}/>
                          ) : (
                            <CheckCircle className="text-green-600" size={14}/>
                          )}
                          <span className="text-warm-700 dark:text-dark-surface-600">{ollamaStatus?.error ? 'Ollama not ready' : 'Ollama available'}</span>
                        </div>
                        <button onClick={()=>downloadOllama(['gemma3:4b'])} className="inline-flex items-center gap-1 px-2 py-1 rounded border border-warm-300 dark:border-dark-surface-400"><Download size={12}/> Download default</button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Test */}
              <h3 className="text-sm font-semibold text-warm-900 dark:text-dark-bg-800 mt-6 mb-2">Test</h3>
              <div className="space-y-2">
                <textarea value={testPrompt} onChange={(e)=>setTestPrompt(e.target.value)} className="w-full h-20 px-3 py-2 rounded-lg border border-warm-300 dark:border-dark-surface-400 bg-cream-50 dark:bg-dark-surface-100 text-sm"/>
                <div className="flex items-center justify-between">
                  <div className="text-xs text-warm-600 dark:text-dark-surface-600">Run a quick generation using the current provider and model.</div>
                  <button onClick={runModelTest} disabled={testRunning} className="text-xs inline-flex items-center gap-2 px-2.5 py-1.5 rounded-md border border-warm-300 dark:border-dark-surface-400 bg-warm-50 dark:bg-dark-surface-200 disabled:opacity-50">
                    {testRunning ? <RefreshCw size={12} className="animate-spin"/> : <Zap size={12}/>} {testRunning ? 'Running…' : 'Run Test'}
                  </button>
                </div>
                <pre className="mt-1 w-full min-h-[64px] max-h-56 overflow-auto px-3 py-2 rounded-lg border border-warm-200 dark:border-dark-surface-300 bg-warm-50 dark:bg-dark-surface-200 text-[12px] text-warm-900 dark:text-warm-100 whitespace-pre-wrap">{testOutput || 'Response will appear here…'}</pre>
              </div>

              {saveStatus==='error' && (
                <div className="mt-3 flex items-center gap-2 text-red-600 text-sm">
                  <AlertCircle size={16}/> Failed to save model configuration. Please try again.
                </div>
              )}
              {/* Save bottom right */}
              <div className="mt-6 flex items-center justify-end">
                <button onClick={saveModelConfig} disabled={saveStatus==='saving' || !openaiParamsValid || !anthropicParamsValid || !ollamaParamsValid} className="inline-flex items-center gap-2 px-4 py-2 bg-accent-yellow text-warm-900 rounded-md disabled:opacity-50">
                  {saveStatus==='saving' ? <RefreshCw size={14} className="animate-spin"/> : <Save size={14}/>} {saveStatus==='saving' ? 'Saving…' : 'Save'}
                </button>
              </div>
            </section>
          )
        }}
      />
    </PageLayout>
  );
}
