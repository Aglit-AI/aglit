import React, { useState, useEffect, useRef } from 'react';
import { Plus, Server, Monitor, X, Link } from 'lucide-react';
import { BrandIcon } from '../components/BrandIcon';
import { OAuthManager } from '../components/OAuthManager';
import { PageLayout } from '../components/PageLayout';
import { GoogleSuiteLogo, DatadogLogo, LinearLogo } from '../components/IntegrationLogos';
import { Tabs } from '../components/Tabs';
import { mcpIntegrationService, MCPTool, MCPProvider } from '../services/mcpIntegrationService';
import { useToolVisibilityStore } from '../stores/toolVisibilityStore';
import { getCompanyIcon, getCompanyName, getFriendlyName } from '../utils/toolsDisplay';
import { BrowserRecorder } from '../components/BrowserRecorder';
import { ToolsList } from '../components';

interface ToolsPageProps {
  onNavigate?: (view: string) => void;
  className?: string;
}

export function ToolsPage({ onNavigate, className = "" }: ToolsPageProps) {
  const [tab, setTab] = useState<'enterprise'|'third'|'local'>('enterprise');
  const [showNewToolModal, setShowNewToolModal] = useState(false);
  const [newToolType, setNewToolType] = useState<'mcp' | 'browser' | null>(null);
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleClientSecret, setGoogleClientSecret] = useState('');
  const [connections, setConnections] = useState<any[]>([]);
  const [loadingConnections, setLoadingConnections] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);
  const [providers, setProviders] = useState<MCPProvider[]>([]);
  const [tools, setTools] = useState<MCPTool[]>([]);
  const { hiddenCompanies, hiddenTools, toggleCompany, toggleTool } = useToolVisibilityStore();

  const companyTools = [
    { key: "gsuite", title: "Google Workspace", desc: "Calendar, Drive, Directory", Logo: GoogleSuiteLogo },
    { key: "datadog", title: "Datadog", desc: "Monitoring & Logs", Logo: DatadogLogo },
    { key: "linear", title: "Linear", desc: "Project Management", Logo: LinearLogo },
  ];

  const customTools = [
    { key: "custom1", title: "Custom Slack Bot", desc: "Internal notifications" },
    { key: "custom2", title: "JIRA Automation", desc: "Ticket management" },
  ];

  const handleNewTool = (type: 'mcp' | 'browser') => {
    setNewToolType(type);
    setShowNewToolModal(true);
  };

  const handleCloseModal = () => {
    setShowNewToolModal(false);
    setNewToolType(null);
  };

  // Handle clicking outside modal to close
  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      handleCloseModal();
    }
  };

  // Load saved OAuth settings and MCP metadata on mount
  useEffect(() => {
    const loadOAuthConfig = async () => {
      try {
        const response = await fetch('http://localhost:8080/api/oauth-config');
        if (response.ok) {
          const config = await response.json();
          setGoogleClientId(config.google?.clientId || '');
          // Don't load client secret from server for security reasons
          const savedClientSecret = localStorage.getItem('custom_google_client_secret') || '';
          setGoogleClientSecret(savedClientSecret);
        }
      } catch (error) {
        console.error('Failed to load OAuth config from server:', error);
        // Fallback to localStorage
        const savedClientId = localStorage.getItem('custom_google_client_id') || '';
        const savedClientSecret = localStorage.getItem('custom_google_client_secret') || '';
        setGoogleClientId(savedClientId);
        setGoogleClientSecret(savedClientSecret);
      }
    };

    const loadMcp = async () => {
      try {
        const [p, all] = await Promise.all([
          mcpIntegrationService.getProviders(),
          mcpIntegrationService.getAllTools()
        ]);
        setProviders(p);
        setTools(all);
      } catch (e) {
        console.error('Failed to load MCP providers/tools:', e);
      }
    };

    loadOAuthConfig();
    loadConnections();
    loadMcp();
  }, []);

  // Group tools
  const groupedByProvider: Record<string, MCPTool[]> = tools.reduce((acc, t) => {
    const k = t.providerId || 'other';
    (acc[k] ||= []).push(t);
    return acc;
  }, {} as Record<string, MCPTool[]>);

  const isEnterpriseProvider = (pid: string) => ['google','microsoft'].includes((pid||'').toLowerCase());
  const enterpriseGrouped = Object.fromEntries(
    Object.entries(groupedByProvider).filter(([pid]) => isEnterpriseProvider(pid))
  );
  const localList: MCPTool[] = tools.filter(t => {
    const cat = (t.category || '').toLowerCase();
    const pid = (t.providerId || '').toLowerCase();
    const n = (t.name || '').toLowerCase();
    return pid === 'local' || cat.includes('local') || n.includes('local');
  });
  const thirdList: MCPTool[] = tools.filter(t => !isEnterpriseProvider(t.providerId) && !localList.find(x=>x.name===t.name));

  // Load OAuth connections
  const loadConnections = async () => {
    setLoadingConnections(true);
    try {
      const response = await fetch('http://localhost:8080/auth/connections/default-user');
      if (response.ok) {
        const data = await response.json();
        setConnections(data.connections || []);
      }
    } catch (error) {
      console.error('Failed to load connections:', error);
    } finally {
      setLoadingConnections(false);
    }
  };

  // Handle disconnecting an OAuth connection
  const handleDisconnect = async (provider: string) => {
    if (!confirm(`Are you sure you want to disconnect your ${provider} account? You'll need to re-authenticate to use ${provider} tools.`)) {
      return;
    }

    try {
      const response = await fetch('http://localhost:8080/api/revoke-connection', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          provider: provider,
          userId: 'default-user'
        }),
      });

      const result = await response.json();
      if (result.success) {
        alert(`Successfully disconnected ${provider} account`);
        // Reload connections to update the UI
        loadConnections();
      } else {
        alert(`Failed to disconnect: ${result.error}`);
      }
    } catch (error) {
      console.error('Failed to disconnect:', error);
      alert('Failed to disconnect. Please try again.');
    }
  };

  // Handle saving OAuth settings
  const handleSaveGoogleSettings = () => {
    localStorage.setItem('custom_google_client_id', googleClientId);
    localStorage.setItem('custom_google_client_secret', googleClientSecret);
    
    // Send updated credentials to MCP server
    fetch('http://localhost:8080/api/update-oauth-config', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        provider: 'google',
        clientId: googleClientId || null,
        clientSecret: googleClientSecret || null,
      }),
    }).then(() => {
      alert('Google OAuth settings saved successfully!');
    }).catch((error) => {
      console.error('Failed to save OAuth settings:', error);
      alert('Failed to save settings. Please try again.');
    });
  };

  // Handle Escape key to close modal
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showNewToolModal) {
        handleCloseModal();
      }
    };

    if (showNewToolModal) {
      document.addEventListener('keydown', handleEscape);
      // Prevent body scroll when modal is open
      document.body.style.overflow = 'hidden';
    }

    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.body.style.overflow = 'unset';
    };
  }, [showNewToolModal]);

  return (
    <PageLayout title="Tools" Icon={BrandIcon as any}>
      <Tabs
        items={[{value:'enterprise',label:'Enterprise'},{value:'third',label:'3rd Party'},{value:'local',label:'Local'}]}
        value={tab}
        onChange={(v)=>setTab(v as typeof tab)}
        panels={{
          enterprise: (
            <section className="mt-2 space-y-4">
              <div className="text-xs text-warm-700">Browser automations here run in the cloud.</div>
              {Object.entries(enterpriseGrouped).map(([providerId, items]) => (
                <div key={providerId} className="border border-black/10 rounded-lg bg-white/70 backdrop-blur">
                  <div className="flex items-center justify-between px-3 py-2 bg-white/70 backdrop-blur rounded-t-lg">
                    <div className="flex items-center gap-2">
                      {(() => { const Icon = getCompanyIcon(providerId); return <Icon/> })()}
                      <div className="font-medium">{getCompanyName(providerId)}</div>
                    </div>
                    <label className="text-sm flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={!hiddenCompanies.has(providerId)} onChange={()=>toggleCompany(providerId)} />
                      <span>{hiddenCompanies.has(providerId)? 'Hidden' : 'Visible'}</span>
                    </label>
                  </div>
                  <div className="p-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {items.map(tool => (
                      <div key={tool.name} className="flex items-center justify-between px-2 py-1.5 rounded hover:bg-black/5">
                        <div className="text-sm text-warm-800">{getFriendlyName(tool.name)}</div>
                        <label className="text-xs flex items-center gap-2 cursor-pointer">
                          <input type="checkbox" checked={!hiddenTools.has(tool.name)} onChange={()=>toggleTool(tool.name)} />
                          <span>{hiddenTools.has(tool.name)? 'Hidden' : 'Visible'}</span>
                        </label>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </section>
          ),
          local: (
            <section className="mt-2 space-y-2">
              <div className="text-xs text-warm-700">Local tools only run on localhost.</div>
              {localList.map(tool => (
                <div key={tool.name} className="flex items-center justify-between px-3 py-2 border border-black/10 rounded-lg bg-white/70 backdrop-blur">
                  <div className="text-sm text-warm-800">{getFriendlyName(tool.name)}</div>
                  <label className="text-xs flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={!hiddenTools.has(tool.name)} onChange={()=>toggleTool(tool.name)} />
                    <span>{hiddenTools.has(tool.name)? 'Hidden' : 'Visible'}</span>
                  </label>
                </div>
              ))}
            </section>
          ),
          third: (
            <section className="mt-2 space-y-2">
              {thirdList.map(tool => (
                <div key={tool.name} className="flex items-center justify-between px-3 py-2 border border-black/10 rounded-lg bg-white/70 backdrop-blur">
                  <div className="text-sm text-warm-800">{getFriendlyName(tool.name)}</div>
                  <label className="text-xs flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={!hiddenTools.has(tool.name)} onChange={()=>toggleTool(tool.name)} />
                    <span>{hiddenTools.has(tool.name)? 'Hidden' : 'Visible'}</span>
                  </label>
                </div>
              ))}
            </section>
          )
        }}
      />

        {/* Enterprise tab */}
        {tab==='enterprise' && (
          <section className="mt-4 space-y-3">
            {Object.entries(enterpriseGrouped).map(([providerId, items]) => (
              <div key={providerId} className="rounded border border-warm-300">
                <div className="flex items-center justify-between px-3 py-2 bg-white/70">
                  <div className="flex items-center gap-2">
                    {(() => { const Icon = getCompanyIcon(providerId); return <Icon size={16} />; })()}
                    <div className="text-sm font-medium">{getCompanyName(providerId)}</div>
                  </div>
                  <label className="text-sm flex items-center gap-2 cursor-pointer">
                    <input 
                      type="checkbox" 
                      checked={!hiddenCompanies.has(providerId)} 
                      onChange={() => toggleCompany(providerId)} 
                    />
                    <span>{hiddenCompanies.has(providerId) ? 'Hidden' : 'Visible'}</span>
                  </label>
                </div>
                <div className="p-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                  {items.map(tool => (
                    <div key={tool.name} className="px-3 py-3 rounded border hover:bg-warm-200/40">
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <div className="text-sm font-medium">{tool.name}</div>
                          {tool.description && (
                            <div className="text-xs text-warm-600 mt-1">{tool.description}</div>
                          )}
                          {tool.category && (
                            <div className="text-xs text-warm-500 mt-1 capitalize">{tool.category}</div>
                          )}
                        </div>
                        <label className="text-xs flex items-center gap-2 cursor-pointer ml-3">
                          <input 
                            type="checkbox" 
                            checked={!hiddenTools.has(tool.name)} 
                            onChange={() => toggleTool(tool.name)} 
                          />
                          <span>{hiddenTools.has(tool.name) ? 'Hidden' : 'Visible'}</span>
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Browser tab */}
        {tab==='browser' && (
          <div className="fixed inset-0 bg-white/80 dark:bg-dark-surface-100/90 backdrop-blur z-50">
            <BrowserRecorder />
          </div>
        )}

        {/* 3rd Party tab */}
        {tab==='third' && (
          <section className="mt-4 space-y-2">
            {thirdList.map(tool => (
              <div key={tool.name} className="flex items-center justify-between px-3 py-2 border border-black/10 rounded-lg bg-white/70 backdrop-blur">
                <div className="text-sm text-warm-800">{getFriendlyName(tool.name)}</div>
                <label className="text-xs flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={!hiddenTools.has(tool.name)} onChange={()=>toggleTool(tool.name)} />
                  <span>{hiddenTools.has(tool.name)? 'Hidden' : 'Visible'}</span>
                </label>
              </div>
            ))}
          </section>
        )}

        {/* Custom Tools Section */}
        <section>
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[#b71c2b] tracking-wide uppercase mb-2">
              Your Custom Tools
            </h2>
            <p className="text-sm text-zinc-500">
              Tools you've created and configured for your specific workflows.
            </p>
          </div>
          
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            {customTools.map((tool) => (
              <button
                key={tool.key}
                onClick={() => console.log(`Clicked ${tool.title}`)}
                className="h-32 text-left rounded-[22px] bg-[#141418]/90 shadow-lg px-5 py-6 hover:bg-[#1c1c1f] transition flex items-center gap-4 border border-[#2b2b2e]"
              >
                <div className="rounded-full bg-[#1a1a1d] p-3">
                  {/* Placeholder icon to replace IntegrationCard logo */}
                  <BrandIcon className="w-6 h-6 text-zinc-300" />
                </div>
                <div>
                  <div className="text-[15px] font-semibold text-zinc-100">{tool.title}</div>
                  <div className="text-sm text-zinc-400">{tool.desc}</div>
                </div>
              </button>
            ))}
            
            {/* Create New Tool Button - Same size as other cards */}
            <button
              onClick={() => setShowNewToolModal(true)}
              className="h-32 text-left rounded-[22px] border-2 border-dashed border-[#2b2b2e] bg-[#141418]/90 shadow-lg px-5 py-6 hover:bg-[#1c1c1f] hover:border-[#9c1c2a] transition flex flex-col gap-2 items-center justify-center"
            >
              <div className="rounded-full bg-[#1a1a1d] p-3">
                <Plus size={24} className="text-zinc-400" />
              </div>
              <div className="text-center">
                <div className="text-[15px] font-semibold text-zinc-100">Create New Tool</div>
                <div className="text-sm text-zinc-400">Add custom functionality</div>
              </div>
            </button>
          </div>
        </section>

        {/* OAuth Settings Section */}
        <section>
          <div className="mb-6">
            <h2 className="text-sm font-semibold text-accent-yellow-dark dark:text-accent-yellow tracking-wide uppercase mb-2">
              OAuth Configuration
            </h2>
            <p className="text-sm text-warm-600 dark:text-dark-surface-600">
              Configure OAuth credentials for Google and Microsoft integrations. By default, the app uses built-in credentials.
            </p>
          </div>
          
          <div className="bg-white/70 backdrop-blur dark:bg-dark-surface-200/50 rounded-2xl p-6 space-y-6 border border-black/10">
            <div>
              <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 mb-4">Google OAuth Settings</h3>
              
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-warm-800 dark:text-dark-bg-700 mb-2">
                    Client ID
                  </label>
                  <input
                    type="text"
                    value={googleClientId}
                    onChange={(e) => setGoogleClientId(e.target.value)}
                    placeholder="Your Google OAuth Client ID (optional - uses built-in if empty)"
                    className="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-dark-surface-400 bg-white/90 dark:bg-dark-surface-100 text-warm-900 dark:text-dark-bg-800 text-sm"
                  />
                </div>
                
                <div>
                  <label className="block text-sm font-medium text-warm-800 dark:text-dark-bg-700 mb-2">
                    Client Secret
                  </label>
                  <input
                    type="password"
                    value={googleClientSecret}
                    onChange={(e) => setGoogleClientSecret(e.target.value)}
                    placeholder="Your Google OAuth Client Secret (optional - uses built-in if empty)"
                    className="w-full px-3 py-2 rounded-lg border border-black/10 dark:border-dark-surface-400 bg-white/90 dark:bg-dark-surface-100 text-warm-900 dark:text-dark-bg-800 text-sm"
                  />
                </div>
                
                <button 
                  onClick={handleSaveGoogleSettings}
                  className="px-4 py-2 rounded-full bg-gradient-to-r from-[#1A1A1A] to-[#333] text-white shadow-lg hover:shadow-xl transition transform hover:-translate-y-0.5 text-sm font-semibold"
                >
                  Save Google Settings
                </button>
              </div>
            </div>

            <div className="border-t border-warm-200 dark:border-dark-surface-300 pt-6">
              <h4 className="font-medium text-warm-900 dark:text-dark-bg-800 mb-3">
                How to set up your own Google OAuth credentials:
              </h4>
              
              <div className="bg-white dark:bg-dark-surface-100 rounded-lg p-4 text-sm space-y-3">
                <div className="space-y-2">
                  <p className="font-medium text-warm-800 dark:text-dark-bg-700">1. Go to Google Cloud Console</p>
                  <p className="text-warm-600 dark:text-dark-surface-600 ml-4">
                    Visit <code className="bg-warm-100 dark:bg-dark-surface-200 px-2 py-1 rounded text-xs">https://console.cloud.google.com</code> and create a new project or select an existing one.
                  </p>
                </div>
                
                <div className="space-y-2">
                  <p className="font-medium text-warm-800 dark:text-dark-bg-700">2. Enable Required APIs</p>
                  <p className="text-warm-600 dark:text-dark-surface-600 ml-4">
                    Go to "APIs & Services" → "Library" and enable:
                  </p>
                  <ul className="ml-8 text-warm-600 dark:text-dark-surface-600 list-disc space-y-1">
                    <li>Gmail API</li>
                    <li>Google Calendar API</li>
                    <li>Google Drive API</li>
                  </ul>
                </div>
                
                <div className="space-y-2">
                  <p className="font-medium text-warm-800 dark:text-dark-bg-700">3. Create OAuth Credentials</p>
                  <p className="text-warm-600 dark:text-dark-surface-600 ml-4">
                    Go to "APIs & Services" → "Credentials" → "Create Credentials" → "OAuth 2.0 Client IDs"
                  </p>
                  <ul className="ml-8 text-warm-600 dark:text-dark-surface-600 list-disc space-y-1">
                    <li>Application type: <strong>Desktop application</strong></li>
                    <li>Name: Your app name (e.g., "Enterprise Desktop")</li>
                  </ul>
                </div>
                
                <div className="space-y-2">
                  <p className="font-medium text-warm-800 dark:text-dark-bg-700">4. Copy Credentials</p>
                  <p className="text-warm-600 dark:text-dark-surface-600 ml-4">
                    After creation, copy the "Client ID" and "Client secret" and paste them above.
                  </p>
                </div>
                
                <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-3">
                  <p className="text-blue-800 dark:text-blue-300 text-xs">
                    <strong>Note:</strong> Desktop applications automatically support localhost redirects, so no additional redirect URI configuration is needed.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Connection Management Section */}
        <section>
          <div className="mb-6">
            <h2 className="text-sm font-semibold text-accent-yellow-dark dark:text-accent-yellow tracking-wide uppercase mb-2">
              Connected Accounts
            </h2>
            <p className="text-sm text-warm-600 dark:text-dark-surface-600">
              Manage your connected OAuth accounts and revoke access when needed.
            </p>
          </div>
          
          <div className="bg-cream-100/50 dark:bg-dark-surface-200/50 rounded-2xl p-6">
            {loadingConnections ? (
              <div className="text-center py-4">
                <div className="text-warm-600 dark:text-dark-surface-600">Loading connections...</div>
              </div>
            ) : connections.length === 0 ? (
              <div className="text-center py-8">
                <div className="text-warm-600 dark:text-dark-surface-600 mb-2">No connected accounts</div>
                <div className="text-sm text-warm-500 dark:text-dark-surface-500">
                  Connect accounts by using tools that require authentication
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {connections.map((connection) => (
                  <div 
                    key={connection.id}
                    className="flex items-center justify-between p-4 bg-white dark:bg-dark-surface-100 rounded-lg border border-warm-200 dark:border-dark-surface-300"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-gradient-to-r from-blue-500 to-purple-600 flex items-center justify-center text-white font-semibold">
                        {connection.providerName.charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <div className="font-medium text-warm-900 dark:text-dark-bg-800">
                          {connection.providerName}
                        </div>
                        <div className="text-sm text-warm-600 dark:text-dark-surface-600">
                          Connected on {new Date(connection.createdAt).toLocaleDateString()}
                        </div>
                      </div>
                    </div>
                    
                    <button
                      onClick={() => handleDisconnect(connection.providerId)}
                      className="px-4 py-2 text-sm font-medium text-red-600 hover:text-red-700 border border-red-300 hover:border-red-400 rounded-lg transition-colors hover:bg-red-50 dark:hover:bg-red-900/10"
                    >
                      Disconnect
                    </button>
                  </div>
                ))}
                
                <div className="mt-4 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
                  <div className="text-sm text-blue-800 dark:text-blue-300">
                    <strong>💡 Tip:</strong> You can reconnect accounts anytime by using tools that require authentication. 
                    Your data and settings will remain safe when you disconnect.
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* OAuth Connections Section */}
        <section>
          <div className="mb-6">
            <h2 className="text-sm font-semibold text-accent-yellow-dark dark:text-accent-yellow tracking-wide uppercase mb-2">
              Account Integrations
            </h2>
            <p className="text-sm text-warm-600 dark:text-dark-surface-600">
              Connect your Google and Microsoft accounts to enable AI tools to interact with your services.
            </p>
          </div>
          
          <div className="bg-cream-100/50 dark:bg-dark-surface-200/50 rounded-2xl p-6">
            <OAuthManager 
              userId="default-user" // In a real app, this would come from user authentication
              onConnectionChange={(connections) => {
                console.log('Connections updated:', connections);
              }}
            />
          </div>
        </section>
      {/* New Tool Modal */}
      {showNewToolModal && (
        <div 
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
          onClick={handleBackdropClick}
        >
          <div 
            ref={modalRef}
            className="bg-[#1a1a1d] rounded-2xl p-6 max-w-md w-full mx-4 relative"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Close button */}
            <button
              onClick={handleCloseModal}
              className="absolute top-4 right-4 p-2 rounded-lg hover:bg-[#2a2a2d] transition-colors"
              aria-label="Close modal"
            >
              <X size={20} className="text-zinc-400" />
            </button>

            <h3 className="text-xl font-semibold text-white mb-4 pr-8">Create New Tool</h3>
            
            {!newToolType ? (
              <div className="space-y-3">
                <button
                  onClick={() => handleNewTool('mcp')}
                  className="w-full flex items-center gap-3 p-4 rounded-xl bg-[#2a2a2d] hover:bg-[#3a3a3d] transition-colors text-left"
                >
                  <Server size={20} className="text-[#9c1c2a]" />
                  <div>
                    <div className="font-medium text-white">Register MCP Server</div>
                    <div className="text-sm text-zinc-400">Connect to a Model Context Protocol server</div>
                  </div>
                </button>
                
                <button
                  onClick={() => handleNewTool('browser')}
                  className="w-full flex items-center gap-3 p-4 rounded-xl bg-[#2a2a2d] hover:bg-[#3a3a3d] transition-colors text-left"
                >
                  <Monitor size={20} className="text-[#9c1c2a]" />
                  <div>
                    <div className="font-medium text-white">Create from Browser Automation</div>
                    <div className="text-sm text-zinc-400">Automate web interactions with Chromium</div>
                  </div>
                </button>
              </div>
            ) : newToolType === 'mcp' ? (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-zinc-300 mb-2">MCP Server Configuration (JSON)</label>
                  <textarea
                    className="w-full h-32 p-3 rounded-lg bg-[#2a2a2d] border border-[#3a3a3d] text-white text-sm resize-none"
                    placeholder="Paste your MCP server configuration JSON here..."
                  />
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={handleCloseModal}
                    className="flex-1 px-4 py-2 rounded-lg bg-[#2a2a2d] text-white hover:bg-[#3a3a3d] transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      console.log('Registering MCP server...');
                      handleCloseModal();
                    }}
                    className="flex-1 px-4 py-2 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2a] transition-colors"
                  >
                    Register
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="text-center">
                  <Monitor size={48} className="text-[#9c1c2a] mx-auto mb-3" />
                  <p className="text-zinc-400">
                    Browser automation tool creation will open in a new tab with Chromium and chat interface.
                  </p>
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={handleCloseModal}
                    className="flex-1 px-4 py-2 rounded-lg bg-[#2a2a2d] text-white hover:bg-[#3a3a3d] transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      console.log('Opening browser automation...');
                      // Here you would open the browser automation page
                      onNavigate?.('browser-automation');
                      handleCloseModal();
                    }}
                    className="flex-1 px-4 py-2 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2a] transition-colors"
                  >
                    Open Browser Automation
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </PageLayout>
  );
}
