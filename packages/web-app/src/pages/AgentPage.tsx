import { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import { useParams } from 'react-router-dom';

import type { PublishableAgentInfo } from '@aglit-ai/types';

import { LogoBadge } from '../components/LogoBadge';
import {
    ArrowLeft,
    Bot,
    Chrome,
    FileText,
    Globe,
    HelpCircle,
    Link,
    MessageSquare,
    Monitor,
    Paperclip,
    Settings,
    Shield,
    Terminal,
    Wrench,
} from '../components/icons';
import { STORE_BASE_URL } from '../config';
import { useStartupSplash } from '../hooks/useStartupSplash';

type TabId = 'overview' | 'tools' | 'security';

// Pagination
const TOOLS_PER_PAGE = 6;

// Built-in tool prefixes (first-party tools)
const BUILTIN_PREFIXES = [
  'p1_app_',
  'p1_asset_',
  'p1_browser_',
  'p1_desktop_',
  'p1_file_',
  'p1_image_',
  'p1_code-debugger_',
  'p1_system_',
  'p1_terminal_',
];

/**
 * Check if a tool ID is a built-in (first-party) tool
 */
function isBuiltInTool(toolId: string): boolean {
  return BUILTIN_PREFIXES.some(
    prefix => toolId.startsWith(prefix) || toolId.includes(`__${prefix.replace('p1_', '')}`)
  );
}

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

// Tool category colors
const TOOL_CATEGORY_COLORS: Record<string, string> = {
  browser: 'text-blue-400',
  terminal: 'text-green-400',
  desktop: 'text-purple-400',
  asset: 'text-yellow-400',
  file: 'text-orange-400',
  system: 'text-slate-400',
  image: 'text-pink-400',
  app: 'text-cyan-400',
};

/**
 * Parse a tool ID into a readable display name and category
 */
function parseToolId(toolId: string): { displayName: string; category: string } {
  // Remove common prefixes
  const name = toolId.replace(/^p1_/, '').replace(/^mcp__[^_]+__/, '');

  // Detect category from the name
  let category = 'system';
  for (const cat of Object.keys(TOOL_CATEGORY_COLORS)) {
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

  return { displayName, category };
}

// Directory variable tooltips
const DIRECTORY_TOOLTIPS: Record<string, string> = {
  '${session}':
    'Temporary session directory for this agent run. Files here are cleaned up after the session ends.',
  '${workspace}': 'The current project or working directory opened by the user.',
};

/**
 * Get tooltip for a directory path variable
 */
function getDirectoryTooltip(dir: string): string | undefined {
  return DIRECTORY_TOOLTIPS[dir];
}

// App ID display names and icons
const APP_ID_DISPLAY: Record<string, { name: string; icon: React.ReactNode }> = {
  browser: { name: 'Sandboxed Browser', icon: <Chrome className="h-3.5 w-3.5 text-blue-400" /> },
};

/**
 * Get display info for an app ID
 */
function getAppDisplay(appId: string): { name: string; icon: React.ReactNode | null } {
  const display = APP_ID_DISPLAY[appId.toLowerCase()];
  if (display) {
    return display;
  }
  return { name: appId, icon: null };
}

// Category icon component mapping
function getCategoryIcon(category: string): React.ReactNode {
  const colorClass = TOOL_CATEGORY_COLORS[category] || 'text-slate-400';
  const iconClass = `h-4 w-4 ${colorClass}`;

  switch (category) {
    case 'browser':
      return <Globe className={iconClass} />;
    case 'terminal':
      return <Terminal className={iconClass} />;
    case 'desktop':
      return <Monitor className={iconClass} />;
    case 'asset':
      return <Paperclip className={iconClass} />;
    case 'file':
      return <FileText className={iconClass} />;
    case 'image':
      return <FileText className={iconClass} />;
    case 'app':
      return <Monitor className={iconClass} />;
    default:
      return <Wrench className={iconClass} />;
  }
}

/**
 * Public page for displaying published agent information.
 * URL pattern: /agents/:agentId (store.aglit.ai)
 */
export function AgentPage() {
  const { agentId } = useParams<{ agentId: string }>();

  // Hide startup splash immediately - this page doesn't need auth
  useStartupSplash(true);

  const [state, setState] = useState<AgentPageState>({
    loading: true,
    error: null,
    agent: null,
  });
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [toolsPage, setToolsPage] = useState(0);

  useEffect(() => {
    if (!agentId) {
      setState({
        loading: false,
        error: 'Invalid agent URL. Agent ID is required.',
        agent: null,
      });
      return;
    }

    const fetchAgentInfo = async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout

      try {
        // Fetch from store API - uses /agents/:agentId/info endpoint
        const response = await fetch(`${STORE_BASE_URL}/agents/${agentId}/info`, {
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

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
        clearTimeout(timeoutId);
        const isTimeout = err instanceof Error && err.name === 'AbortError';
        setState({
          loading: false,
          error: isTimeout
            ? 'Request timed out. Make sure the public-api worker is running on port 8787.'
            : err instanceof Error
              ? err.message
              : 'Failed to load agent information',
          agent: null,
        });
      }
    };

    fetchAgentInfo();
  }, [agentId]);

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
  const hasSecurityConfig =
    agent.browserProfile || agent.terminalProfile || agent.desktopAppProfile;

  // Get platform info
  const platformInfo = agent.platform ? PLATFORM_NAMES[agent.platform] : null;
  const providerName = agent.provider ? PROVIDER_NAMES[agent.provider] || agent.provider : null;

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 overflow-y-auto">
      {/* Background effects */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-0 left-1/4 h-[600px] w-[600px] rounded-full bg-blue-500/20 blur-[150px] animate-pulse" />
        <div
          className="absolute bottom-0 right-1/4 h-[500px] w-[500px] rounded-full bg-slate-700/20 blur-[150px] animate-pulse"
          style={{ animationDelay: '1s' }}
        />
      </div>

      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-blue-400/10 bg-slate-950/80 backdrop-blur-md">
        <div className="mx-auto max-w-4xl px-4 py-4 flex items-center justify-between">
          <a
            href="/"
            className="flex items-center gap-3 text-blue-200/80 hover:text-cyan-300 transition-colors"
          >
            <LogoBadge variant="default" />
          </a>
          {/* Download Agent Button */}
          <a
            href={`aglit-ai://agents/${agentId}`}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-cyan-500 to-blue-500 text-white text-sm font-medium hover:from-cyan-400 hover:to-blue-400 transition-all shadow-lg shadow-cyan-500/25"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
              />
            </svg>
            <span>Download Agent</span>
          </a>
        </div>
      </header>

      {/* Main content */}
      <main className="relative z-10 mx-auto max-w-4xl w-full px-4 py-6 sm:py-8 pb-20">
        {/* Agent header */}
        <div className="text-center mb-6">
          <div className="flex items-center justify-center gap-3 sm:gap-4 mb-3">
            <div className="w-10 h-10 sm:w-14 sm:h-14 bg-gradient-to-br from-blue-500/20 to-cyan-500/20 rounded-lg sm:rounded-xl flex items-center justify-center border border-blue-400/20 flex-shrink-0">
              <Bot className="h-5 w-5 sm:h-7 sm:w-7 text-cyan-400" />
            </div>
            <h1 className="text-xl sm:text-2xl md:text-3xl font-bold text-white">{agent.name}</h1>
          </div>
          {agent.shortDescription && (
            <p className="text-blue-200/70 text-sm sm:text-base max-w-2xl mx-auto">
              {agent.shortDescription}
            </p>
          )}
          {/* Platform & Categories */}
          <div className="flex flex-wrap justify-center gap-2 mt-4">
            {platformInfo && (
              <span className="px-2.5 py-1 rounded-full bg-green-500/10 border border-green-400/20 text-green-300 text-xs font-medium">
                {platformInfo.icon} Available for {platformInfo.name}
              </span>
            )}
            {agent.categories &&
              agent.categories.map(category => (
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
              Tools{' '}
              {agent.toolIds && agent.toolIds.length > 0 && (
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
        <div className="rounded-xl border border-blue-400/10 bg-slate-900/30 backdrop-blur-sm overflow-hidden">
          <div className="max-h-[350px] sm:max-h-[400px] overflow-y-auto p-4 sm:p-6">
            {/* Overview Tab */}
            {activeTab === 'overview' && (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* Left Column - System Prompt (2/3) */}
                <div className="lg:col-span-2 order-2 lg:order-1">
                  {agent.systemPrompt && (
                    <section className="rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden h-full">
                      <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
                        <Bot className="h-4 w-4 text-cyan-400" />
                        <h2 className="text-sm font-medium text-white">System Prompt</h2>
                      </div>
                      <div className="p-4 max-h-[280px] overflow-y-auto text-xs text-slate-300 leading-relaxed markdown-content">
                        <Markdown
                          components={{
                            h1: ({ children }) => (
                              <h1 className="text-base font-bold text-white mt-3 mb-2">
                                {children}
                              </h1>
                            ),
                            h2: ({ children }) => (
                              <h2 className="text-sm font-bold text-white mt-3 mb-1">{children}</h2>
                            ),
                            h3: ({ children }) => (
                              <h3 className="text-xs font-semibold text-white mt-2 mb-1">
                                {children}
                              </h3>
                            ),
                            p: ({ children }) => <p className="mb-2">{children}</p>,
                            strong: ({ children }) => (
                              <strong className="font-semibold text-white">{children}</strong>
                            ),
                            em: ({ children }) => <em className="italic">{children}</em>,
                            code: ({ children }) => (
                              <code className="bg-slate-900/70 px-1.5 py-0.5 rounded text-cyan-300 text-[11px]">
                                {children}
                              </code>
                            ),
                            pre: ({ children }) => (
                              <pre className="bg-slate-900/70 p-3 rounded-lg overflow-x-auto my-2">
                                {children}
                              </pre>
                            ),
                            ul: ({ children }) => (
                              <ul className="list-disc pl-4 my-2">{children}</ul>
                            ),
                            ol: ({ children }) => (
                              <ol className="list-decimal pl-4 my-2">{children}</ol>
                            ),
                            li: ({ children }) => <li className="mb-1">{children}</li>,
                            a: ({ href, children }) => (
                              <a
                                href={href}
                                className="text-cyan-400 hover:text-cyan-300 underline"
                              >
                                {children}
                              </a>
                            ),
                            blockquote: ({ children }) => (
                              <blockquote className="border-l-2 border-slate-600 pl-3 italic my-2 text-slate-400">
                                {children}
                              </blockquote>
                            ),
                          }}
                        >
                          {agent.systemPrompt}
                        </Markdown>
                      </div>
                    </section>
                  )}
                </div>

                {/* Right Column - Example Phrases, Config, Assets (1/3) */}
                <div className="lg:col-span-1 order-1 lg:order-2 flex flex-col gap-3">
                  {/* Example Phrases */}
                  {agent.examplePhrases &&
                    agent.examplePhrases.length > 0 &&
                    (() => {
                      const hasOtherSections =
                        providerName || agent.model || (agent.assets && agent.assets.length > 0);
                      return (
                        <section
                          className={`rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden ${!hasOtherSections ? 'flex-1 flex flex-col' : ''}`}
                        >
                          <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
                            <MessageSquare className="h-4 w-4 text-blue-400" />
                            <h2 className="text-sm font-medium text-white">Examples</h2>
                          </div>
                          <div
                            className={`p-3 space-y-2 overflow-y-auto ${hasOtherSections ? 'max-h-28' : 'flex-1'}`}
                          >
                            {agent.examplePhrases.map((phrase, idx) => (
                              <div
                                key={idx}
                                className="text-xs text-blue-100/80 px-3 py-2 rounded-lg bg-slate-900/50 border border-slate-700/30 overflow-hidden"
                              >
                                <span className="line-clamp-2">{phrase.phrase}</span>
                              </div>
                            ))}
                          </div>
                        </section>
                      );
                    })()}

                  {/* Configuration Info */}
                  {(providerName || agent.model) && (
                    <section className="rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden">
                      <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
                        <Settings className="h-4 w-4 text-slate-400" />
                        <h2 className="text-sm font-medium text-white">Configuration</h2>
                      </div>
                      <div className="p-3 space-y-2.5">
                        {providerName && (
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-slate-400">Provider</span>
                            <span className="text-xs text-white font-medium">{providerName}</span>
                          </div>
                        )}
                        {agent.model && (
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-slate-400">Model</span>
                            <span className="text-xs text-white font-mono truncate ml-2">
                              {agent.model}
                            </span>
                          </div>
                        )}
                      </div>
                    </section>
                  )}

                  {/* Assets */}
                  {agent.assets && agent.assets.length > 0 && (
                    <section className="rounded-xl border border-slate-700/50 bg-slate-800/30 overflow-hidden">
                      <div className="px-4 py-3 border-b border-slate-700/50 flex items-center gap-2.5">
                        <Paperclip className="h-4 w-4 text-slate-400" />
                        <h2 className="text-sm font-medium text-white">Assets</h2>
                        <span className="text-xs text-slate-500 ml-auto">
                          {agent.assets.length}
                        </span>
                      </div>
                      <div className="p-2 space-y-1 max-h-24 overflow-y-auto">
                        {agent.assets.map(asset => (
                          <div
                            key={asset.id}
                            className="flex items-center gap-2.5 px-3 py-2 rounded-lg bg-slate-900/50 text-xs"
                          >
                            {asset.type === 'url' ? (
                              <Link className="h-3.5 w-3.5 text-blue-400 flex-shrink-0" />
                            ) : (
                              <FileText className="h-3.5 w-3.5 text-slate-400 flex-shrink-0" />
                            )}
                            <span className="text-white truncate">{asset.label}</span>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              </div>
            )}

            {/* Tools Tab */}
            {activeTab === 'tools' && (
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-blue-200/60 text-sm">
                  <Wrench className="h-4 w-4" />
                  <span>{agent.toolIds?.length || 0} tools available</span>
                </div>
                {agent.toolIds && agent.toolIds.length > 0 ? (
                  <div className="space-y-4">
                    {/* Tools grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {agent.toolIds
                        .slice(toolsPage * TOOLS_PER_PAGE, (toolsPage + 1) * TOOLS_PER_PAGE)
                        .map(toolId => {
                          const { displayName, category } = parseToolId(toolId);
                          const isBuiltin = isBuiltInTool(toolId);
                          return (
                            <div
                              key={toolId}
                              className="rounded-lg border border-slate-700/50 bg-slate-800/30 p-3 hover:border-slate-600 hover:bg-slate-800/50 transition-colors"
                            >
                              <div className="flex items-center gap-3">
                                <div className="flex-shrink-0">{getCategoryIcon(category)}</div>
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2">
                                    <h3 className="text-sm font-medium text-white truncate">
                                      {displayName}
                                    </h3>
                                    <span
                                      className={`px-1.5 py-0.5 text-[10px] rounded font-medium whitespace-nowrap flex-shrink-0 ${
                                        isBuiltin
                                          ? 'bg-blue-500/20 text-blue-300 border border-blue-400/30'
                                          : 'bg-purple-500/20 text-purple-300 border border-purple-400/30'
                                      }`}
                                    >
                                      {isBuiltin ? 'Built-in' : 'Custom'}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                    {/* Pagination */}
                    {agent.toolIds.length > TOOLS_PER_PAGE && (
                      <div className="flex items-center justify-center gap-2 pt-2">
                        <button
                          onClick={() => setToolsPage(Math.max(0, toolsPage - 1))}
                          disabled={toolsPage === 0}
                          className="px-3 py-1.5 rounded-md text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed bg-slate-800/50 text-blue-200/70 hover:bg-slate-700/50 hover:text-blue-200"
                        >
                          Previous
                        </button>
                        <span className="text-xs text-blue-200/50">
                          Page {toolsPage + 1} of {Math.ceil(agent.toolIds.length / TOOLS_PER_PAGE)}
                        </span>
                        <button
                          onClick={() =>
                            setToolsPage(
                              Math.min(
                                Math.ceil(agent.toolIds!.length / TOOLS_PER_PAGE) - 1,
                                toolsPage + 1
                              )
                            )
                          }
                          disabled={
                            toolsPage >= Math.ceil(agent.toolIds.length / TOOLS_PER_PAGE) - 1
                          }
                          className="px-3 py-1.5 rounded-md text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed bg-slate-800/50 text-blue-200/70 hover:bg-slate-700/50 hover:text-blue-200"
                        >
                          Next
                        </button>
                      </div>
                    )}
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
                          <span className="text-sm font-medium text-white">Browser Profile</span>
                        </div>
                        {agent.browserProfile.description && (
                          <p className="text-xs text-blue-200/60 mb-3">
                            {agent.browserProfile.description}
                          </p>
                        )}
                        <div>
                          <span className="text-xs text-blue-300/60 block mb-2">
                            Allowed Origins:
                          </span>
                          {agent.browserProfile.allowedOrigins &&
                          agent.browserProfile.allowedOrigins.length > 0 ? (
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
                          ) : (
                            <span className="px-2 py-1 rounded bg-yellow-500/20 border border-yellow-400/30 text-xs text-yellow-200/80">
                              ⚠️ Has access to all websites (no restrictions)
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Terminal Profile */}
                    {agent.terminalProfile && (
                      <div className="rounded-lg border border-slate-700/50 bg-slate-800/30 p-4">
                        <div className="flex items-center gap-2 mb-2">
                          <Terminal className="h-5 w-5 text-green-400" />
                          <span className="text-sm font-medium text-white">Container Profile</span>
                        </div>
                        {agent.terminalProfile.description && (
                          <p className="text-xs text-blue-200/60 mb-3">
                            {agent.terminalProfile.description}
                          </p>
                        )}
                        <div className="space-y-2">
                          {agent.terminalProfile.allowedCommands &&
                            agent.terminalProfile.allowedCommands.length > 0 && (
                              <div>
                                <span className="text-xs text-blue-300/60 block mb-1">
                                  Allowed Commands
                                </span>
                                <div className="flex flex-wrap gap-1.5">
                                  {agent.terminalProfile.allowedCommands.map((cmd, idx) => (
                                    <span
                                      key={idx}
                                      className="px-2 py-0.5 rounded bg-slate-700/50 text-xs text-green-200/70 font-mono"
                                    >
                                      {cmd}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                          {agent.terminalProfile.allowedReadDirectories &&
                            agent.terminalProfile.allowedReadDirectories.length > 0 && (
                              <div>
                                <span className="text-xs text-blue-300/60 block mb-1">
                                  Read Access
                                </span>
                                <div className="flex flex-wrap gap-1.5">
                                  {agent.terminalProfile.allowedReadDirectories.map((dir, idx) => {
                                    const tooltip = getDirectoryTooltip(dir);
                                    return (
                                      <span
                                        key={idx}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-700/50 text-xs text-blue-200/70 font-mono group"
                                      >
                                        {dir}
                                        {tooltip && (
                                          <span className="relative">
                                            <HelpCircle className="h-3 w-3 text-blue-400/60 hover:text-blue-300 cursor-help" />
                                            <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-2 rounded bg-slate-900 border border-slate-700 text-[11px] text-blue-200/80 opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 w-[280px] leading-relaxed shadow-lg">
                                              {tooltip}
                                            </span>
                                          </span>
                                        )}
                                      </span>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          {agent.terminalProfile.allowedWriteDirectories &&
                            agent.terminalProfile.allowedWriteDirectories.length > 0 && (
                              <div>
                                <span className="text-xs text-blue-300/60 block mb-1">
                                  Write Access
                                </span>
                                <div className="flex flex-wrap gap-1.5">
                                  {agent.terminalProfile.allowedWriteDirectories.map((dir, idx) => {
                                    const tooltip = getDirectoryTooltip(dir);
                                    return (
                                      <span
                                        key={idx}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-700/50 text-xs text-yellow-200/70 font-mono group"
                                      >
                                        {dir}
                                        {tooltip && (
                                          <span className="relative">
                                            <HelpCircle className="h-3 w-3 text-yellow-400/60 hover:text-yellow-300 cursor-help" />
                                            <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-2 rounded bg-slate-900 border border-slate-700 text-[11px] text-blue-200/80 opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 w-[280px] leading-relaxed shadow-lg">
                                              {tooltip}
                                            </span>
                                          </span>
                                        )}
                                      </span>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                        </div>
                      </div>
                    )}

                    {/* Desktop App Profile */}
                    {agent.desktopAppProfile && (
                      <div className="rounded-lg border border-slate-700/50 bg-slate-800/30 p-4">
                        <div className="flex items-center gap-2 mb-2">
                          <Monitor className="h-5 w-5 text-purple-400" />
                          <span className="text-sm font-medium text-white">Allowed Apps</span>
                        </div>
                        {agent.desktopAppProfile.description && (
                          <p className="text-xs text-blue-200/60 mb-3">
                            {agent.desktopAppProfile.description}
                          </p>
                        )}
                        <div>
                          {agent.desktopAppProfile.allowedAppIds &&
                          agent.desktopAppProfile.allowedAppIds.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {agent.desktopAppProfile.allowedAppIds.map((appId, idx) => {
                                const { name, icon } = getAppDisplay(appId);
                                return (
                                  <span
                                    key={idx}
                                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-slate-700/50 text-xs text-blue-200/70"
                                  >
                                    {icon}
                                    <span className={icon ? '' : 'font-mono'}>{name}</span>
                                  </span>
                                );
                              })}
                            </div>
                          ) : (
                            <span className="px-2 py-1 rounded bg-yellow-500/20 border border-yellow-400/30 text-xs text-yellow-200/80">
                              Has access to all desktop applications (no restrictions)
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/10 p-4">
                    <p className="text-sm text-yellow-200/80">
                      ⚠️ No security profiles configured. This agent may have unrestricted access to
                      browser, terminal, and desktop applications.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer info */}
        <div className="mt-6 pt-4 border-t border-blue-400/10 text-center">
          <p className="text-xs text-blue-200/50">
            Published{' '}
            {new Date(agent.uploadedAt).toLocaleDateString('en-US', {
              year: 'numeric',
              month: 'long',
              day: 'numeric',
            })}
            {agent.version && ` • Version ${agent.version}`}
          </p>
        </div>
      </main>

      {/* Fixed Security Warning - Always visible at bottom */}
      <div className="fixed bottom-0 left-0 right-0 z-30 border-t border-yellow-500/30 bg-yellow-900/95 backdrop-blur-sm p-3 sm:p-4">
        <div className="mx-auto max-w-4xl flex items-center gap-3">
          <svg
            className="h-5 w-5 text-yellow-400 flex-shrink-0"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
          <p className="text-xs sm:text-sm text-yellow-200/90">
            <span className="font-medium text-yellow-300">Security Notice:</span> Only download
            agents from people you trust. Agents can have full access to your computer.
          </p>
        </div>
      </div>
    </div>
  );
}

export default AgentPage;
