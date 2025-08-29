import React, { useState, useEffect } from 'react';
import { Settings, Globe, Key, TestTube, Trash2, RefreshCw, Save, AlertCircle, Zap, Shield } from 'lucide-react';
import { View } from '../stores/chatStore';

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
  google?: {
    clientId: string;
  };
  microsoft?: {
    clientId: string;
  };
}

interface ModelConfig {
  openai?: {
    apiKey: string;
    enabled: boolean;
    models: string[];
  };
  anthropic?: {
    apiKey: string;
    enabled: boolean;
    models: string[];
  };
  grok?: {
    apiKey: string;
    enabled: boolean;
    models: string[];
  };
  gemini?: {
    apiKey: string;
    enabled: boolean;
    models: string[];
  };
  ollama?: {
    enabled: boolean;
    models: string[];
    endpoint: string;
  };
}

export function SettingsPage({ onNavigate }: SettingsPageProps) {
  const [activeTab, setActiveTab] = useState<'oauth' | 'models'>('oauth');
  const [connections, setConnections] = useState<OAuthConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState<string | null>(null);
  const [oauthConfig, setOauthConfig] = useState<OAuthConfig>({});
  const [modelConfig, setModelConfig] = useState<ModelConfig>({});
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  useEffect(() => {
    loadConnections();
    loadOAuthConfig();
    loadModelConfig();
  }, []);

  const loadConnections = async () => {
    try {
      const response = await fetch('http://localhost:8080/api/connections');
      if (response.ok) {
        const data = await response.json();
        setConnections(data);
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
          // Refresh connections after a delay to show new connection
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
      const response = await fetch('http://localhost:8080/api/update-model-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(modelConfig)
      });

      if (response.ok) {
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

  const testE2EFlow = async () => {
    setTesting('e2e');
    try {
      // Test the full flow: OAuth + MCP tools + API calls
      const response = await fetch('http://localhost:8080/api/test-e2e', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includeOAuth: true, includeTools: true })
      });

      if (response.ok) {
        const data = await response.json();
        console.log('E2E Test Results:', data);
        alert(`E2E Test completed:\n- OAuth: ${data.oauth ? '✅' : '❌'}\n- Tools: ${data.tools ? '✅' : '❌'}\n- APIs: ${data.apis ? '✅' : '❌'}`);
      }
    } catch (error) {
      console.error('E2E test failed:', error);
      alert('E2E test failed. Check console for details.');
    } finally {
      setTesting(null);
    }
  };

  return (
    <div className="flex flex-col h-full p-6 overflow-auto">
      {/* Header */}
      <div className="flex items-center gap-3 mb-8">
        <Settings className="text-accent-yellow" size={24} />
        <h1 className="text-2xl font-semibold text-warm-900 dark:text-dark-bg-800">Settings</h1>
      </div>

      {/* Tabs */}
      <div className="flex space-x-1 mb-8">
        <button
          onClick={() => setActiveTab('oauth')}
          className={`px-6 py-3 rounded-lg font-medium transition-colors ${
            activeTab === 'oauth'
              ? 'bg-accent-yellow text-warm-900'
              : 'text-warm-600 dark:text-dark-surface-600 hover:text-warm-800 dark:hover:text-dark-bg-800 hover:bg-warm-100 dark:hover:bg-dark-surface-100'
          }`}
        >
          <div className="flex items-center gap-2">
            <Shield size={20} />
            OAuth & Security
          </div>
        </button>
        <button
          onClick={() => setActiveTab('models')}
          className={`px-6 py-3 rounded-lg font-medium transition-colors ${
            activeTab === 'models'
              ? 'bg-accent-yellow text-warm-900'
              : 'text-warm-600 dark:text-dark-surface-600 hover:text-warm-800 dark:hover:text-dark-bg-800 hover:bg-warm-100 dark:hover:bg-dark-surface-100'
          }`}
        >
          <div className="flex items-center gap-2">
            <Zap size={20} />
            AI Models
          </div>
        </button>
      </div>

      <div className="space-y-8 max-w-4xl">
        {activeTab === 'oauth' && (
          <>{renderOAuthTab()}</>
        )}
        
        {activeTab === 'models' && (
          <>{renderModelsTab()}</>
        )}
      </div>
    </div>
  );

  function renderOAuthTab() {
    return (
      <>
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
        {/* OAuth Configuration Section */}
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
              {saveStatus === 'saving' ? (
                <RefreshCw size={16} className="animate-spin" />
              ) : (
                <Save size={16} />
              )}
              {saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved!' : 'Save'}
            </button>
          </div>

          <div className="grid md:grid-cols-2 gap-6">
            {/* Google OAuth */}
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

            {/* Microsoft OAuth */}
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

        {/* Connected Accounts Section */}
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
      </div>
    </div>
  );
}