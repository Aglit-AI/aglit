import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';

import type { PublishableAgentInfo } from '@aglit-ai/types';

import { LogoBadge } from '../components/LogoBadge';
import { ArrowLeft, Bot, Globe, Lock, Shield, Terminal, Wrench } from '../components/icons';
import { API_BASE_URL } from '../config';

type TabId = 'overview' | 'tools' | 'security';

// Platform display names
const PLATFORM_NAMES: Record<string, { name: string; icon: string }> = {
  darwin: { name: 'macOS', icon: '' },
  linux: { name: 'Linux', icon: '🐧' },
  win32: { name: 'Windows', icon: '🪟' },
};

// Provider display names
const PROVIDER_NAMES: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
};

interface AgentPageState {
  loading: boolean;
  error: string | null;
  agent: PublishableAgentInfo | null;
}

// Tool category icons and colors
const TOOL_CATEGORIES: Record<string, { icon: string; color: string; description: string }> = {
  browser: { icon: '🌐', color: 'blue', description: 'Browser automation and web interaction' },
  terminal: { icon: '💻', color: 'green', description: 'Terminal and command execution' },
  desktop: { icon: '🖥️', color: 'purple', description: 'Desktop application control' },
  asset: { icon: '📎', color: 'yellow', description: 'Asset and file management' },
  file: { icon: '📁', color: 'orange', description: 'File operations' },
  system: { icon: '⚙️', color: 'slate', description: 'System utilities' },
};

/**
 * Parse a tool ID into a readable display name and category
 */
function parseToolId(toolId: string): { displayName: string; category: string; description: string } {
  // Remove common prefixes
  let name = toolId.replace(/^p1_/, '').replace(/^mcp__[^_]+__/, '');

  // Detect category from the name
  let category = 'system';
  for (const cat of Object.keys(TOOL_CATEGORIES)) {
    if (name.toLowerCase().includes(cat)) {
      category = cat;
      break;
    }
  }

  // Convert snake_case to Title Case
  const displayName = name
    .split('_')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

  // Generate a description based on the tool name
  const description = generateToolDescription(name, category);

  return { displayName, category, description };
}

function generateToolDescription(name: string, category: string): string {
  const lowerName = name.toLowerCase();

  if (lowerName.includes('navigate')) return 'Navigate to URLs and web pages';
  if (lowerName.includes('click')) return 'Click on elements and coordinates';
  if (lowerName.includes('type')) return 'Type text and keyboard input';
  if (lowerName.includes('screenshot')) return 'Capture screenshots';
  if (lowerName.includes('scroll')) return 'Scroll within windows';
  if (lowerName.includes('view')) return 'View and inspect content';
  if (lowerName.includes('open')) return 'Open applications or resources';
  if (lowerName.includes('close')) return 'Close applications or resources';
  if (lowerName.includes('list')) return 'List available items';
  if (lowerName.includes('execute')) return 'Execute commands or scripts';
  if (lowerName.includes('read')) return 'Read content or files';
  if (lowerName.includes('write')) return 'Write content or files';
  if (lowerName.includes('update')) return 'Update existing content';
  if (lowerName.includes('annotate')) return 'Add annotations and highlights';
  if (lowerName.includes('drag')) return 'Drag and drop operations';
  if (lowerName.includes('recording')) return 'Screen recording control';
  if (lowerName.includes('cursor')) return 'Mouse cursor control';
  if (lowerName.includes('displays')) return 'Display and screen information';
  if (lowerName.includes('logs')) return 'View logs and output';
  if (lowerName.includes('tab')) return 'Browser tab management';
  if (lowerName.includes('enter')) return 'Submit or confirm input';

  return TOOL_CATEGORIES[category]?.description || 'Utility tool';
}

/**
 * Public page for displaying published agent information.
 * URL pattern: /users/:userId/agents/:agentId
 */
export function AgentPage() {
  const { userId, agentId } = useParams<{ userId: string; agentId: string }>();
  const [state, setState] = useState<AgentPageState>({
    loading: true,
    error: null,
    agent: null,
  });
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [exampleIndex, setExampleIndex] = useState(0);

  // Auto-rotate example phrases
  useEffect(() => {
    if (!state.agent?.examplePhrases || state.agent.examplePhrases.length <= 1) return;
    const interval = setInterval(() => {
      setExampleIndex((prev) => (prev + 1) % state.agent!.examplePhrases!.length);
    }, 5000);
    return () => clearInterval(interval);
  }, [state.agent?.examplePhrases]);

  useEffect(() => {
    if (!userId || !agentId) {
      setState({
        loading: false,
        error: 'Invalid agent URL. Both user ID and agent ID are required.',
        agent: null,
      });
      return;
    }

    const fetchAgentInfo = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/users/${userId}/agents/${agentId}/info`);

        if (!response.ok) {
          if (response.status === 404) {
            setState({
              loading: false,
              error: 'Agent not found. It may have been unpublished or the link is incorrect.',
              agent: null,
            });
            return;
          }
          throw new Error(`Failed to fetch agent info: ${response.statusText}`);
        }

        const agentInfo: PublishableAgentInfo = await response.json();
        setState({
          loading: false,
          error: null,
          agent: agentInfo,
        });
      } catch (err) {
        setState({
          loading: false,
          error: err instanceof Error ? err.message : 'Failed to load agent information',
          agent: null,
        });
      }
    };

    fetchAgentInfo();
  }, [userId, agentId]);

  if (state.loading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin h-8 w-8 border-2 border-cyan-400 border-t-transparent rounded-full mx-auto mb-4" />
          <p className="text-blue-200/70 text-sm">Loading agent information...</p>
        </div>
      </div>
    );
  }

  if (state.error || !state.agent) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 flex items-center justify-center px-4">
        <div className="text-center max-w-md">
          <div className="w-16 h-16 bg-blue-500/10 rounded-full flex items-center justify-center mx-auto mb-4">
            <Bot className="h-8 w-8 text-blue-400" />
          </div>
          <h1 className="text-xl font-bold text-white mb-2">Agent Not Found</h1>
          <p className="text-blue-200/70 text-sm mb-6">{state.error}</p>
          <a
            href="/"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-500/10 border border-blue-400/20 text-blue-300 text-sm font-medium hover:bg-blue-500/20 hover:border-blue-400/40 transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Go Home</span>
          </a>
        </div>
      </div>
    );
  }

  const { agent } = state;
  const hasSecurityConfig = agent.browserProfile || agent.terminalProfile || agent.desktopAppProfile;

  // Get platform info
  const platformInfo = agent.platform ? PLATFORM_NAMES[agent.platform] : null;
  const providerName = agent.provider ? PROVIDER_NAMES[agent.provider] || agent.provider : null;

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 overflow-y-auto">
      {/* Background effects */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-0 left-1/4 h-[600px] w-[600px] rounded-full bg-blue-500/20 blur-[150px] animate-pulse" />
        <div className="absolute bottom-0 right-1/4 h-[500px] w-[500px] rounded-full bg-slate-700/20 blur-[150px] animate-pulse" style={{ animationDelay: '1s' }} />
      </div>

      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-blue-400/10 bg-slate-950/80 backdrop-blur-md">
        <div className="mx-auto max-w-4xl px-4 py-4 flex items-center justify-center">
          <a href="/" className="flex items-center gap-3 text-blue-200/80 hover:text-cyan-300 transition-colors">
            <LogoBadge variant="default" />
          </a>
        </div>
      </header>

      {/* Main content */}
      <main className="relative z-10 mx-auto max-w-4xl w-full px-4 py-6 sm:py-8">
        {/* Agent header */}
        <div className="text-center mb-6">
          <div className="w-20 h-20 bg-gradient-to-br from-blue-500/20 to-cyan-500/20 rounded-2xl flex items-center justify-center mx-auto mb-4 border border-blue-400/20">
            <Bot className="h-10 w-10 text-cyan-400" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-white mb-2">{agent.name}</h1>
          {agent.shortDescription && (
            <p className="text-blue-200/70 text-sm sm:text-base max-w-2xl mx-auto">{agent.shortDescription}</p>
          )}
          {/* Platform & Categories */}
          <div className="flex flex-wrap justify-center gap-2 mt-4">
            {platformInfo && (
              <span className="px-2.5 py-1 rounded-full bg-green-500/10 border border-green-400/20 text-green-300 text-xs font-medium">
                {platformInfo.icon} Available for {platformInfo.name}
              </span>
            )}
            {agent.categories && agent.categories.map((category) => (
              <span
                key={category}
                className="px-2.5 py-1 rounded-full bg-blue-500/10 border border-blue-400/20 text-blue-300 text-xs font-medium"
              >
                {category}
              </span>
            ))}
          </div>
        </div>

        {/* Tabs */}
        <div className="mb-6">
          <div className="flex gap-1 p-1 rounded-lg bg-slate-800/50 border border-blue-400/10">
            <button
              onClick={() => setActiveTab('overview')}
              className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                activeTab === 'overview'
                  ? 'bg-blue-500/20 text-cyan-300 border border-blue-400/30'
                  : 'text-blue-200/60 hover:text-blue-200/80 hover:bg-slate-700/30'
              }`}
            >
              Overview
            </button>
            <button
              onClick={() => setActiveTab('tools')}
              className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                activeTab === 'tools'
                  ? 'bg-blue-500/20 text-cyan-300 border border-blue-400/30'
                  : 'text-blue-200/60 hover:text-blue-200/80 hover:bg-slate-700/30'
              }`}
            >
              Tools {agent.toolIds && agent.toolIds.length > 0 && (
                <span className="ml-1 text-xs opacity-60">({agent.toolIds.length})</span>
              )}
            </button>
            <button
              onClick={() => setActiveTab('security')}
              className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                activeTab === 'security'
                  ? 'bg-blue-500/20 text-cyan-300 border border-blue-400/30'
                  : 'text-blue-200/60 hover:text-blue-200/80 hover:bg-slate-700/30'
              }`}
            >
              Security
            </button>
          </div>
        </div>

        {/* Tab Content */}
        <div className="space-y-6">
          {/* Overview Tab */}
          {activeTab === 'overview' && (
            <>
              {/* Example Phrases Carousel */}
              {agent.examplePhrases && agent.examplePhrases.length > 0 && (
                <div className="mb-6 text-center">
                  <div className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-800/50 border border-blue-400/10">
                    <span className="text-cyan-400">"</span>
                    <p className="text-sm text-blue-100/80 italic truncate max-w-md">
                      {agent.examplePhrases[exampleIndex]?.phrase}
                    </p>
                    <span className="text-cyan-400">"</span>
                  </div>
                  {agent.examplePhrases.length > 1 && (
                    <div className="flex justify-center gap-1.5 mt-2">
                      {agent.examplePhrases.map((_, idx) => (
                        <button
                          key={idx}
                          onClick={() => setExampleIndex(idx)}
                          className={`w-1.5 h-1.5 rounded-full transition-colors ${
                            idx === exampleIndex ? 'bg-cyan-400' : 'bg-slate-600 hover:bg-slate-500'
                          }`}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Configuration Info */}
              {(providerName || agent.model || agent.startDirectory) && (
                <section className="rounded-xl border border-blue-400/20 bg-slate-900/50 backdrop-blur-sm overflow-hidden mb-6">
                  <div className="px-4 py-3 border-b border-blue-400/10 flex items-center gap-2">
                    <span className="text-lg">⚙️</span>
                    <h2 className="text-sm font-semibold text-white">Configuration</h2>
                  </div>
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {providerName && (
                      <div>
                        <span className="text-xs text-blue-200/50 block mb-1">Provider</span>
                        <span className="text-sm text-blue-100">{providerName}</span>
                      </div>
                    )}
                    {agent.model && (
                      <div>
                        <span className="text-xs text-blue-200/50 block mb-1">Model</span>
                        <span className="text-sm text-blue-100 font-mono">{agent.model}</span>
                      </div>
                    )}
                    {agent.startDirectory && (
                      <div className="sm:col-span-2">
                        <span className="text-xs text-blue-200/50 block mb-1">Working Directory</span>
                        <code className="text-sm text-blue-100 font-mono">{agent.startDirectory}</code>
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* Assets */}
              {agent.assets && agent.assets.length > 0 && (
                <section className="rounded-xl border border-blue-400/20 bg-slate-900/50 backdrop-blur-sm overflow-hidden mb-6">
                  <div className="px-4 py-3 border-b border-blue-400/10 flex items-center gap-2">
                    <span className="text-lg">📎</span>
                    <h2 className="text-sm font-semibold text-white">Assets</h2>
                    <span className="text-xs text-blue-200/50">({agent.assets.length})</span>
                  </div>
                  <div className="p-4 space-y-2">
                    {agent.assets.map((asset) => (
                      <div
                        key={asset.id}
                        className="flex items-start gap-3 p-3 rounded-lg bg-slate-800/30 border border-slate-700/30"
                      >
                        <span className="text-lg">{asset.type === 'url' ? '🔗' : '📄'}</span>
                        <div className="flex-1 min-w-0">
                          <h3 className="text-sm font-medium text-white">{asset.label}</h3>
                          {asset.description && (
                            <p className="text-xs text-blue-200/50 mt-0.5">{asset.description}</p>
                          )}
                          <span className="text-[10px] text-blue-300/40 font-mono">{asset.type}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* System Prompt */}
              {agent.systemPrompt && (
                <section className="rounded-xl border border-blue-400/20 bg-slate-900/50 backdrop-blur-sm overflow-hidden">
                  <div className="px-4 py-3 border-b border-blue-400/10 flex items-center gap-2">
                    <Bot className="h-4 w-4 text-cyan-400" />
                    <h2 className="text-sm font-semibold text-white">System Prompt</h2>
                  </div>
                  <div className="p-4 max-h-64 overflow-y-auto">
                    <pre className="text-sm text-blue-100/80 whitespace-pre-wrap font-mono leading-relaxed">
                      {agent.systemPrompt}
                    </pre>
                  </div>
                </section>
              )}
            </>
          )}

          {/* Tools Tab */}
          {activeTab === 'tools' && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-blue-200/60 text-sm">
                <Wrench className="h-4 w-4" />
                <span>{agent.toolIds?.length || 0} tools available</span>
              </div>
              {agent.toolIds && agent.toolIds.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {agent.toolIds.map((toolId) => {
                    const { displayName, category, description } = parseToolId(toolId);
                    const categoryInfo = TOOL_CATEGORIES[category] || TOOL_CATEGORIES.system;
                    return (
                      <div
                        key={toolId}
                        className="rounded-lg border border-slate-700/50 bg-slate-800/30 p-4 hover:border-blue-400/30 hover:bg-slate-800/50 transition-colors"
                      >
                        <div className="flex items-start gap-3">
                          <span className="text-xl">{categoryInfo.icon}</span>
                          <div className="flex-1 min-w-0">
                            <h3 className="text-sm font-medium text-white truncate">{displayName}</h3>
                            <p className="text-xs text-blue-200/50 mt-0.5">{description}</p>
                            <code className="text-[10px] text-blue-300/40 font-mono mt-2 block truncate">{toolId}</code>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm text-blue-200/50">No tools configured for this agent.</p>
              )}
            </div>
          )}

          {/* Security Tab */}
          {activeTab === 'security' && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-blue-200/60 text-sm">
                <Shield className="h-4 w-4" />
                <span>Security configuration</span>
              </div>
              {hasSecurityConfig ? (
                <div className="space-y-3">
                  {/* Browser Profile */}
                  {agent.browserProfile && (
                    <div className="rounded-lg border border-slate-700/50 bg-slate-800/30 p-4">
                      <div className="flex items-center gap-2 mb-2">
                        <Globe className="h-5 w-5 text-blue-400" />
                        <span className="text-sm font-medium text-white">{agent.browserProfile.name}</span>
                      </div>
                      {agent.browserProfile.description && (
                        <p className="text-xs text-blue-200/60 mb-3">{agent.browserProfile.description}</p>
                      )}
                      {agent.browserProfile.allowedOrigins && agent.browserProfile.allowedOrigins.length > 0 && (
                        <div>
                          <span className="text-xs text-blue-300/60 block mb-2">Allowed Origins:</span>
                          <div className="flex flex-wrap gap-1.5">
                            {agent.browserProfile.allowedOrigins.map((origin, idx) => (
                              <span
                                key={idx}
                                className="px-2 py-1 rounded bg-slate-700/50 text-xs text-blue-200/70 font-mono"
                              >
                                {origin}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Terminal Profile */}
                  {agent.terminalProfile && (
                    <div className="rounded-lg border border-slate-700/50 bg-slate-800/30 p-4">
                      <div className="flex items-center gap-2 mb-2">
                        <Terminal className="h-5 w-5 text-green-400" />
                        <span className="text-sm font-medium text-white">{agent.terminalProfile.name}</span>
                      </div>
                      {agent.terminalProfile.description && (
                        <p className="text-xs text-blue-200/60">{agent.terminalProfile.description}</p>
                      )}
                    </div>
                  )}

                  {/* Desktop App Profile */}
                  {agent.desktopAppProfile && (
                    <div className="rounded-lg border border-slate-700/50 bg-slate-800/30 p-4">
                      <div className="flex items-center gap-2 mb-2">
                        <Lock className="h-5 w-5 text-purple-400" />
                        <span className="text-sm font-medium text-white">{agent.desktopAppProfile.name}</span>
                      </div>
                      {agent.desktopAppProfile.description && (
                        <p className="text-xs text-blue-200/60">{agent.desktopAppProfile.description}</p>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-sm text-blue-200/50">No security profiles configured for this agent.</p>
              )}
            </div>
          )}
        </div>

        {/* Footer info */}
        <div className="mt-8 pt-6 border-t border-blue-400/10 text-center">
          <p className="text-xs text-blue-200/50">
            Published {new Date(agent.uploadedAt).toLocaleDateString('en-US', {
              year: 'numeric',
              month: 'long',
              day: 'numeric',
            })}
            {agent.version && ` • Version ${agent.version}`}
          </p>
        </div>

        {/* Security Warning */}
        <div className="mt-6 rounded-lg border border-yellow-500/30 bg-yellow-500/10 p-4">
          <div className="flex items-start gap-3">
            <svg className="h-5 w-5 text-yellow-400 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <div>
              <h4 className="text-sm font-medium text-yellow-300">Security Notice</h4>
              <p className="text-xs text-yellow-200/70 mt-1">
                Only download agents from people you trust. Agents can have full access to your computer based on their security settings.
              </p>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

export default AgentPage;
