import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AgentConfig, DEFAULT_DESKTOP_APP_PROFILE_IDS } from '@aglit-ai/types';
import { Dialog, Transition } from '@headlessui/react';
import {
    AlertTriangle,
    ArrowLeft,
    Bot,
    Clock,
    Download,
    FileText,
    Globe,
    Loader2,
    MessageSquare,
    Monitor,
    Shield,
    Terminal,
    Wrench,
    X,
} from 'lucide-react';

import { MarkdownRenderer } from '../../../../components/MarkdownRenderer';

// Get the agent store URL from environment (e.g., https://store.aglit.ai or http://localhost:8788)
const AGENT_STORE_URL = import.meta.env.VITE_AGENT_STORE_URL || 'https://store.aglit.ai';

/**
 * Build a regex pattern to match the configured agent store URL.
 * Handles both production (https://store.aglit.ai) and dev (http://localhost:port) URLs.
 */
function buildStoreUrlPattern(): RegExp {
  try {
    const url = new URL(AGENT_STORE_URL);
    const host = url.host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // Escape regex special chars
    const protocol = url.protocol === 'https:' ? 'https' : 'https?'; // Allow http for localhost
    return new RegExp(`^${protocol}:\\/\\/${host}\\/agents\\/([^/]+)\\/?$`, 'i');
  } catch {
    // Fallback to production pattern if URL parsing fails
    return /^https:\/\/store\.aglit\.ai\/agents\/([^/]+)\/?$/i;
  }
}

const STORE_URL_PATTERN = buildStoreUrlPattern();

/**
 * Normalize an import URL to the correct API format.
 * Uses the configured VITE_AGENT_STORE_URL from environment.
 */
function normalizeImportUrl(url: string): string {
  const trimmed = url.trim();
  const match = trimmed.match(STORE_URL_PATTERN);
  if (match) {
    const [, agentId] = match;
    return `${AGENT_STORE_URL}/agents/${agentId}`;
  }
  return trimmed;
}

/**
 * Check if a URL is a valid Aglit agent import URL.
 * Validates against the configured VITE_AGENT_STORE_URL.
 */
function isValidImportUrl(url: string): boolean {
  return STORE_URL_PATTERN.test(url.trim());
}

type ImportStep = 'input' | 'preview' | 'importing' | 'success' | 'error';
type PreviewTab = 'overview' | 'tools' | 'security';

/** Profile data extracted from agent archive for preview display */
interface ProfilesMap {
  browserProfiles: Record<string, any>;
  terminalProfiles: Record<string, any>;
  desktopAppProfiles: Record<string, any>;
}

/** Result of fetching agent preview */
interface PreviewResult {
  agents: AgentConfig[];
  profiles: ProfilesMap;
}

interface AgentImportDialogProps {
  /** Whether the dialog is open */
  isOpen: boolean;
  /** Callback when the dialog should close */
  onClose: () => void;
  /** Callback to fetch agent preview from URL - returns agents and profiles */
  onFetchPreview: (url: string) => Promise<PreviewResult>;
  /** Callback to import the agent */
  onImport: (url: string) => Promise<AgentConfig[]>;
  /** Callback when import is successful */
  onImportSuccess?: (agents: AgentConfig[]) => void;
  /** Initial URL to pre-fill (e.g., from deep link) */
  initialUrl?: string;
}

// Built-in tool prefixes for categorization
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

function isBuiltInTool(toolId: string): boolean {
  return BUILTIN_PREFIXES.some(
    prefix => toolId.startsWith(prefix) || toolId.includes(`__${prefix.replace('p1_', '')}`)
  );
}

function parseToolId(toolId: string): { displayName: string; category: string } {
  const name = toolId.replace(/^p1_/, '').replace(/^mcp__[^_]+__/, '');
  let category = 'system';
  const categories = ['browser', 'terminal', 'desktop', 'asset', 'file', 'image', 'app'];
  for (const cat of categories) {
    if (name.toLowerCase().includes(cat)) {
      category = cat;
      break;
    }
  }
  const displayName = name
    .split('_')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
  return { displayName, category };
}

interface SecuritySummary {
  mode: 'real-machine' | 'unknown';
  hasBrowserProfile: boolean;
  hasTerminalProfile: boolean;
  toolCount: number;
  autoExecuteCount: number;
  desktopProfileLabel: string;
  desktopProfileIsDefault: boolean;
}

function getSecuritySummary(agent: AgentConfig): SecuritySummary {
  const securityConfig = agent.securityConfig;
  const toolContexts = agent.toolIdToAgentSpecificToolContext || {};
  let autoExecuteCount = 0;
  for (const context of Object.values(toolContexts)) {
    if (context?.autoExecute) autoExecuteCount++;
  }
  return {
    mode: securityConfig?.mode || 'unknown',
    hasBrowserProfile: !!securityConfig?.browserProfileId,
    hasTerminalProfile: !!securityConfig?.terminalProfileId,
    toolCount: agent.toolIds?.length || 0,
    autoExecuteCount,
    desktopProfileLabel:
      (securityConfig?.desktopAppProfileId ||
        DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP) ===
      DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
        ? 'All apps & desktop'
        : 'Custom profile',
    desktopProfileIsDefault:
      (securityConfig?.desktopAppProfileId ||
        DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP) ===
      DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  };
}

/** Tabbed preview component for the agent import dialog */
function TabbedAgentPreview({
  agent,
  activeTab,
  onTabChange,
  profiles,
}: {
  agent: AgentConfig;
  activeTab: PreviewTab;
  onTabChange: (tab: PreviewTab) => void;
  profiles: ProfilesMap;
}) {
  const security = useMemo(() => getSecuritySummary(agent), [agent]);
  const toolContexts = agent.toolIdToAgentSpecificToolContext || {};
  const TOOLS_PER_PAGE = 6;

  // Get the actual profile data for display
  const browserProfileId = agent.securityConfig?.browserProfileId;
  const terminalProfileId = agent.securityConfig?.terminalProfileId;
  const desktopAppProfileId = agent.securityConfig?.desktopAppProfileId;

  const browserProfile = browserProfileId ? profiles.browserProfiles[browserProfileId] : null;
  const terminalProfile = terminalProfileId ? profiles.terminalProfiles[terminalProfileId] : null;
  const desktopAppProfile = desktopAppProfileId
    ? profiles.desktopAppProfiles[desktopAppProfileId]
    : null;
  const [toolsPage, setToolsPage] = useState(0);

  return (
    <div className="space-y-4">
      {/* Agent Header */}
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400 to-blue-600">
          {agent.picture ? (
            <img src={agent.picture} alt="" className="h-full w-full rounded-lg object-cover" />
          ) : (
            <Bot className="h-5 w-5 text-white" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-neutral-900 dark:text-white">
            {agent.name || 'Unnamed Agent'}
          </h3>
          {agent.shortDescription && (
            <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
              {agent.shortDescription}
            </p>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 rounded-lg bg-sky-50 p-1 dark:bg-slate-800">
        <button
          onClick={() => onTabChange('overview')}
          className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            activeTab === 'overview'
              ? 'bg-white text-sky-700 shadow-sm dark:bg-slate-700 dark:text-sky-300'
              : 'text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-300'
          }`}
        >
          Overview
        </button>
        <button
          onClick={() => onTabChange('tools')}
          className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            activeTab === 'tools'
              ? 'bg-white text-sky-700 shadow-sm dark:bg-slate-700 dark:text-sky-300'
              : 'text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-300'
          }`}
        >
          Tools
          {security.toolCount > 0 && (
            <span className="ml-1 text-xs opacity-60">({security.toolCount})</span>
          )}
        </button>
        <button
          onClick={() => onTabChange('security')}
          className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            activeTab === 'security'
              ? 'bg-white text-sky-700 shadow-sm dark:bg-slate-700 dark:text-sky-300'
              : 'text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-300'
          }`}
        >
          Security
        </button>
      </div>

      {/* Tab Content */}
      <div className="rounded-lg border border-sky-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800/50">
        {/* Overview Tab */}
        {activeTab === 'overview' && (
          <div className="space-y-4">
            {/* System Prompt (2/3) and Example Phrases (1/3) side by side */}
            <div className="grid grid-cols-3 gap-4">
              {/* System Prompt - 2/3 width */}
              <div className="col-span-2 flex flex-col">
                <div className="flex items-center gap-2 mb-2">
                  <FileText className="h-4 w-4 text-sky-500" />
                  <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                    System Prompt
                  </span>
                </div>
                {agent.systemPrompt ? (
                  <div className="h-32 overflow-y-auto text-xs text-slate-600 dark:text-slate-300 pr-2">
                    <MarkdownRenderer
                      content={agent.systemPrompt}
                      className="prose prose-xs prose-slate dark:prose-invert max-w-none break-words [&_p]:text-xs [&_p]:leading-relaxed [&_li]:text-xs [&_code]:text-[10px]"
                    />
                  </div>
                ) : (
                  <p className="text-xs text-slate-400 dark:text-slate-500 italic">
                    No system prompt configured
                  </p>
                )}
              </div>

              {/* Example Phrases - 1/3 width */}
              <div className="col-span-1 flex flex-col">
                <div className="flex items-center gap-2 mb-2">
                  <MessageSquare className="h-4 w-4 text-sky-500" />
                  <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                    Example Phrases
                  </span>
                </div>
                {agent.examplePhrases && agent.examplePhrases.length > 0 ? (
                  <div className="h-32 overflow-y-auto space-y-1 pr-2">
                    {agent.examplePhrases.map((phrase, idx) => (
                      <p
                        key={idx}
                        className="text-xs text-slate-600 dark:text-slate-300 break-words"
                      >
                        {typeof phrase === 'string' ? phrase : phrase.phrase}
                      </p>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-400 dark:text-slate-500 italic">
                    No example phrases
                  </p>
                )}
              </div>
            </div>

            {/* Categories */}
            {agent.categories && agent.categories.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {agent.categories.map(cat => (
                  <span
                    key={cat}
                    className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-700 text-xs dark:bg-sky-900/30 dark:text-sky-300"
                  >
                    {cat}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tools Tab */}
        {activeTab === 'tools' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400 text-sm">
              <Wrench className="h-4 w-4 text-sky-500" />
              <span>{security.toolCount} tools available</span>
            </div>
            {agent.toolIds && agent.toolIds.length > 0 ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {agent.toolIds
                    .slice(toolsPage * TOOLS_PER_PAGE, (toolsPage + 1) * TOOLS_PER_PAGE)
                    .map(toolId => {
                      const { displayName } = parseToolId(toolId);
                      const isBuiltin = isBuiltInTool(toolId);
                      const autoExecute = toolContexts[toolId]?.autoExecute;
                      return (
                        <div
                          key={toolId}
                          className="flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1.5 dark:border-slate-700 dark:bg-slate-900"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Wrench className="h-3 w-3 flex-shrink-0 text-sky-500" />
                            <span className="text-xs text-slate-700 dark:text-slate-200 truncate">
                              {displayName}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 flex-shrink-0">
                            {autoExecute && (
                              <span className="px-1.5 py-0.5 text-[10px] rounded bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                                Auto
                              </span>
                            )}
                            <span
                              className={`px-1.5 py-0.5 text-[10px] rounded ${
                                isBuiltin
                                  ? 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300'
                                  : 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300'
                              }`}
                            >
                              {isBuiltin ? 'Built-in' : 'Custom'}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                </div>
                {agent.toolIds.length > TOOLS_PER_PAGE && (
                  <div className="flex items-center justify-center gap-2 pt-2">
                    <button
                      onClick={() => setToolsPage(Math.max(0, toolsPage - 1))}
                      disabled={toolsPage === 0}
                      className="px-2 py-1 rounded text-xs font-medium disabled:opacity-40 bg-sky-100 text-sky-700 hover:bg-sky-200 dark:bg-slate-700 dark:text-slate-300"
                    >
                      Previous
                    </button>
                    <span className="text-xs text-slate-400">
                      {toolsPage + 1}/{Math.ceil(agent.toolIds.length / TOOLS_PER_PAGE)}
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
                      disabled={toolsPage >= Math.ceil(agent.toolIds.length / TOOLS_PER_PAGE) - 1}
                      className="px-2 py-1 rounded text-xs font-medium disabled:opacity-40 bg-sky-100 text-sky-700 hover:bg-sky-200 dark:bg-slate-700 dark:text-slate-300"
                    >
                      Next
                    </button>
                  </div>
                )}
              </>
            ) : (
              <p className="text-sm text-slate-500 dark:text-slate-400">
                No tools configured for this agent.
              </p>
            )}
          </div>
        )}

        {/* Security Tab */}
        {activeTab === 'security' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-neutral-500 dark:text-neutral-400 text-sm">
              <Shield className="h-4 w-4" />
              <span>Security configuration</span>
            </div>

            {browserProfile || terminalProfile || desktopAppProfile ? (
              <div className="space-y-3">
                {/* Browser Profile */}
                {browserProfile && (
                  <div className="rounded-xl border border-neutral-200/70 bg-white/80 p-4 dark:border-slate-700/70 dark:bg-slate-900/70">
                    <div className="flex items-center gap-2 mb-2">
                      <Globe className="h-5 w-5 text-sky-500" />
                      <span className="text-sm font-medium text-neutral-800 dark:text-white">
                        Browser Profile
                      </span>
                    </div>
                    {browserProfile.description && (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-3">
                        {browserProfile.description}
                      </p>
                    )}
                    <div>
                      <span className="text-[10px] font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500 block mb-2">
                        Allowed Origins
                      </span>
                      {browserProfile.settings?.securitySettings?.allowedOrigins?.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {browserProfile.settings.securitySettings.allowedOrigins.map(
                            (origin: string, idx: number) => (
                              <span
                                key={idx}
                                className="px-2 py-1 rounded bg-neutral-100 dark:bg-slate-800 text-xs text-neutral-700 dark:text-neutral-300 font-mono"
                              >
                                {origin}
                              </span>
                            )
                          )}
                        </div>
                      ) : (
                        <span className="px-2 py-1 rounded bg-amber-100 border border-amber-300 text-xs text-amber-700 dark:bg-amber-900/30 dark:border-amber-500/50 dark:text-amber-300">
                          Has access to all websites (no restrictions)
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* Terminal/Container Profile */}
                {terminalProfile && (
                  <div className="rounded-xl border border-neutral-200/70 bg-white/80 p-4 dark:border-slate-700/70 dark:bg-slate-900/70">
                    <div className="flex items-center gap-2 mb-2">
                      <Terminal className="h-5 w-5 text-green-500" />
                      <span className="text-sm font-medium text-neutral-800 dark:text-white">
                        Container Profile
                      </span>
                    </div>
                    {terminalProfile.description && (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-3">
                        {terminalProfile.description}
                      </p>
                    )}
                    <div className="space-y-3">
                      {/* Allowed Commands */}
                      {terminalProfile.settings?.securitySettings?.allowedCommands?.length > 0 && (
                        <div>
                          <span className="text-[10px] font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500 block mb-1">
                            Allowed Commands
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {terminalProfile.settings.securitySettings.allowedCommands.map(
                              (cmd: string, idx: number) => (
                                <span
                                  key={idx}
                                  className="px-2 py-0.5 rounded bg-neutral-100 dark:bg-slate-800 text-xs text-green-700 dark:text-green-400 font-mono"
                                >
                                  {cmd}
                                </span>
                              )
                            )}
                          </div>
                        </div>
                      )}
                      {/* Read Directories */}
                      {terminalProfile.settings?.securitySettings?.allowedReadDirectories?.length >
                        0 && (
                        <div>
                          <span className="text-[10px] font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500 block mb-1">
                            Read Access
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {terminalProfile.settings.securitySettings.allowedReadDirectories.map(
                              (dir: string, idx: number) => (
                                <span
                                  key={idx}
                                  className="px-2 py-0.5 rounded bg-neutral-100 dark:bg-slate-800 text-xs text-neutral-700 dark:text-neutral-300 font-mono"
                                >
                                  {dir}
                                </span>
                              )
                            )}
                          </div>
                        </div>
                      )}
                      {/* Write Directories */}
                      {terminalProfile.settings?.securitySettings?.allowedWriteDirectories?.length >
                        0 && (
                        <div>
                          <span className="text-[10px] font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500 block mb-1">
                            Write Access
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {terminalProfile.settings.securitySettings.allowedWriteDirectories.map(
                              (dir: string, idx: number) => (
                                <span
                                  key={idx}
                                  className="px-2 py-0.5 rounded bg-neutral-100 dark:bg-slate-800 text-xs text-amber-700 dark:text-amber-400 font-mono"
                                >
                                  {dir}
                                </span>
                              )
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Desktop App Profile */}
                {desktopAppProfile && (
                  <div className="rounded-xl border border-neutral-200/70 bg-white/80 p-4 dark:border-slate-700/70 dark:bg-slate-900/70">
                    <div className="flex items-center gap-2 mb-2">
                      <Monitor className="h-5 w-5 text-purple-500" />
                      <span className="text-sm font-medium text-neutral-800 dark:text-white">
                        Allowed Apps
                      </span>
                    </div>
                    {desktopAppProfile.description && (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-3">
                        {desktopAppProfile.description}
                      </p>
                    )}
                    <div>
                      {desktopAppProfile.allowedAppIds?.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {desktopAppProfile.allowedAppIds.map((appId: string, idx: number) => (
                            <span
                              key={idx}
                              className="px-2 py-1 rounded bg-neutral-100 dark:bg-slate-800 text-xs text-neutral-700 dark:text-neutral-300"
                            >
                              {appId}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="px-2 py-1 rounded bg-amber-100 border border-amber-300 text-xs text-amber-700 dark:bg-amber-900/30 dark:border-amber-500/50 dark:text-amber-300">
                          Has access to all desktop applications (no restrictions)
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-500/50 dark:bg-amber-900/30">
                <p className="text-sm text-amber-700 dark:text-amber-300">
                  No security profiles configured. This agent may have unrestricted access to
                  browser, terminal, and desktop applications.
                </p>
              </div>
            )}

            {/* Auto-execute Warning */}
            {security.autoExecuteCount > 0 && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-500/60 dark:bg-amber-900/30">
                <Clock className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="text-xs text-amber-700 dark:text-amber-200">
                  <span className="font-medium">{security.autoExecuteCount} tool(s)</span> are
                  configured to auto-execute without approval.
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * AgentImportDialog provides a multi-step flow for importing agents:
 * 1. User enters the import URL
 * 2. System fetches and displays agent preview with security warnings
 * 3. User confirms import after reviewing the agent configuration
 * 4. Agent is imported and user is notified of success
 */
export function AgentImportDialog({
  isOpen,
  onClose,
  onFetchPreview,
  onImport,
  onImportSuccess,
  initialUrl,
}: AgentImportDialogProps) {
  const [step, setStep] = useState<ImportStep>('input');
  const [importUrl, setImportUrl] = useState('');
  const [previewAgents, setPreviewAgents] = useState<AgentConfig[]>([]);
  const [previewProfiles, setPreviewProfiles] = useState<ProfilesMap>({
    browserProfiles: {},
    terminalProfiles: {},
    desktopAppProfiles: {},
  });
  const [importedAgents, setImportedAgents] = useState<AgentConfig[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewTab, setPreviewTab] = useState<PreviewTab>('overview');
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);

  // Track if we've already attempted auto-fetch for this URL
  const lastAutoFetchedUrl = useRef<string>('');

  // Populate importUrl from initialUrl when dialog opens with a pre-filled URL
  useEffect(() => {
    if (isOpen && initialUrl && initialUrl.trim()) {
      setImportUrl(initialUrl.trim());
    }
  }, [isOpen, initialUrl]);

  const resetState = useCallback(() => {
    setStep('input');
    setImportUrl('');
    setPreviewAgents([]);
    setPreviewProfiles({
      browserProfiles: {},
      terminalProfiles: {},
      desktopAppProfiles: {},
    });
    setImportedAgents([]);
    setError(null);
    setLoading(false);
    setPreviewTab('overview');
    setRiskAcknowledged(false);
    lastAutoFetchedUrl.current = '';
  }, []);

  const handleClose = useCallback(() => {
    resetState();
    onClose();
  }, [onClose, resetState]);

  const handleBack = useCallback(() => {
    setStep('input');
    setPreviewAgents([]);
    setError(null);
    setRiskAcknowledged(false);
  }, []);

  const handleFetchPreview = useCallback(
    async (urlToFetch?: string) => {
      const url = urlToFetch || importUrl;
      if (!url.trim()) {
        setError('Please enter an import URL');
        return;
      }

      // Normalize the URL to ensure correct API format
      const normalizedUrl = normalizeImportUrl(url);

      setLoading(true);
      setError(null);

      try {
        const { agents, profiles } = await onFetchPreview(normalizedUrl);
        if (!agents || agents.length === 0) {
          throw new Error('No agents found in the import package');
        }
        setPreviewAgents(agents);
        setPreviewProfiles(profiles);
        setStep('preview');
        // Update the URL to the normalized version
        setImportUrl(normalizedUrl);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch agent preview');
        // Stay on input step if auto-fetch fails
      } finally {
        setLoading(false);
      }
    },
    [importUrl, onFetchPreview]
  );

  // Auto-fetch preview when a valid import URL is pasted
  useEffect(() => {
    const trimmedUrl = importUrl.trim();
    if (
      step === 'input' &&
      !loading &&
      isValidImportUrl(trimmedUrl) &&
      trimmedUrl !== lastAutoFetchedUrl.current
    ) {
      lastAutoFetchedUrl.current = trimmedUrl;
      handleFetchPreview(trimmedUrl);
    }
  }, [importUrl, step, loading, handleFetchPreview]);

  const handleConfirmImport = useCallback(async () => {
    if (!riskAcknowledged) {
      setError('Please acknowledge the security warning before importing');
      return;
    }

    setStep('importing');
    setError(null);

    try {
      // Use normalized URL for import
      const normalizedUrl = normalizeImportUrl(importUrl);
      const agents = await onImport(normalizedUrl);
      setImportedAgents(agents);
      setStep('success');
      onImportSuccess?.(agents);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import agent');
      setStep('error');
    }
  }, [importUrl, onImport, onImportSuccess, riskAcknowledged]);

  const handleRetry = useCallback(() => {
    setError(null);
    setStep('input');
    setRiskAcknowledged(false);
  }, []);

  return (
    <Transition appear show={isOpen} as={Fragment}>
      <Dialog as="div" className="relative z-50" onClose={handleClose}>
        <Transition.Child
          as={Fragment}
          enter="ease-out duration-200"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="ease-in duration-150"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm" />
        </Transition.Child>

        <div className="fixed inset-0 overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4">
            <Transition.Child
              as={Fragment}
              enter="ease-out duration-200"
              enterFrom="opacity-0 scale-95"
              enterTo="opacity-100 scale-100"
              leave="ease-in duration-150"
              leaveFrom="opacity-100 scale-100"
              leaveTo="opacity-0 scale-95"
            >
              <Dialog.Panel className="w-full max-w-2xl transform rounded-2xl bg-white shadow-2xl transition-all dark:bg-slate-900">
                {/* Header */}
                <div className="flex items-center justify-between border-b border-sky-200 px-6 py-4 dark:border-slate-700">
                  <div className="flex items-center gap-2">
                    {step === 'preview' && (
                      <button
                        onClick={handleBack}
                        className="rounded-lg p-1.5 text-slate-500 transition hover:bg-sky-100 hover:text-sky-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-sky-300"
                        title="Back to URL input"
                      >
                        <ArrowLeft className="h-5 w-5" />
                      </button>
                    )}
                    <Dialog.Title className="text-lg font-semibold text-slate-900 dark:text-white">
                      {step === 'input' && 'Import Agent'}
                      {step === 'preview' && 'Review Agent'}
                      {step === 'importing' && 'Importing Agent...'}
                      {step === 'success' && 'Import Successful'}
                      {step === 'error' && 'Import Failed'}
                    </Dialog.Title>
                  </div>
                  <button
                    onClick={handleClose}
                    className="rounded-lg p-2 text-slate-500 transition hover:bg-sky-100 hover:text-sky-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-sky-300"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                {/* Content */}
                <div className="max-h-[70vh] overflow-y-auto px-6 py-4">
                  {/* Step 1: URL Input */}
                  {step === 'input' && (
                    <div className="space-y-4">
                      <p className="text-sm text-slate-600 dark:text-slate-300">
                        Enter the URL of the agent you want to import. This could be a shared agent
                        link or a direct download URL.
                      </p>

                      <div>
                        <label
                          htmlFor="import-url"
                          className="block text-sm font-medium text-slate-700 dark:text-slate-200"
                        >
                          Import URL
                        </label>
                        <input
                          id="import-url"
                          type="url"
                          value={importUrl}
                          onChange={e => {
                            setImportUrl(e.target.value);
                            setError(null);
                          }}
                          placeholder={`${AGENT_STORE_URL}/agents/...`}
                          className="mt-1 w-full rounded-lg border border-sky-300 bg-white px-4 py-2.5 text-sm text-slate-900 placeholder-slate-400 transition focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:placeholder-slate-500 dark:focus:border-sky-400"
                          onKeyDown={e => {
                            if (e.key === 'Enter' && !loading) {
                              handleFetchPreview();
                            }
                          }}
                        />
                      </div>

                      {error && (
                        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
                          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                          {error}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step 2: Preview */}
                  {step === 'preview' && previewAgents.length > 0 && (
                    <div className="space-y-4">
                      {/* URL display */}
                      <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-800/50">
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          Import URL
                        </div>
                        <div className="text-sm text-slate-700 dark:text-slate-200 truncate">
                          {importUrl}
                        </div>
                      </div>

                      {/* Tabbed Preview for each agent */}
                      {previewAgents.map((agent, index) => (
                        <TabbedAgentPreview
                          key={agent.id || index}
                          agent={agent}
                          activeTab={previewTab}
                          onTabChange={setPreviewTab}
                          profiles={previewProfiles}
                        />
                      ))}

                      {/* Risk Acknowledgment Checkbox */}
                      <label className="flex items-start gap-3 cursor-pointer rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-800 dark:bg-amber-950/30">
                        <input
                          type="checkbox"
                          checked={riskAcknowledged}
                          onChange={e => setRiskAcknowledged(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-amber-300 text-amber-600 focus:ring-amber-500 dark:border-amber-700"
                        />
                        <span className="text-sm text-amber-800 dark:text-amber-200">
                          I understand that importing this agent will grant it access to my
                          computer's resources based on its security configuration. I have reviewed
                          the agent's tools and settings.
                        </span>
                      </label>

                      {/* Error display in preview */}
                      {error && (
                        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
                          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                          {error}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step 3: Importing */}
                  {step === 'importing' && (
                    <div className="flex flex-col items-center justify-center py-12">
                      <Loader2 className="h-10 w-10 animate-spin text-sky-500" />
                      <p className="mt-4 text-sm text-slate-600 dark:text-slate-300">
                        Importing agent and related resources...
                      </p>
                    </div>
                  )}

                  {/* Step 4: Success */}
                  {step === 'success' && (
                    <div className="space-y-4">
                      <div className="flex flex-col items-center justify-center py-8">
                        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-100 dark:bg-sky-900/30">
                          <Download className="h-8 w-8 text-sky-600 dark:text-sky-400" />
                        </div>
                        <h3 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
                          Agent Imported Successfully
                        </h3>
                        <p className="mt-2 text-center text-sm text-slate-600 dark:text-slate-300">
                          {importedAgents.length === 1
                            ? `"${importedAgents[0]?.name || 'Unnamed Agent'}" has been added to your agents.`
                            : `${importedAgents.length} agents have been added to your library.`}
                        </p>
                      </div>

                      {importedAgents.length > 0 && (
                        <div className="rounded-lg border border-sky-200 bg-sky-50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
                          <h4 className="text-sm font-medium text-slate-700 dark:text-slate-200">
                            Imported Agents:
                          </h4>
                          <ul className="mt-2 space-y-1">
                            {importedAgents.map((agent, index) => (
                              <li
                                key={agent.id || index}
                                className="text-sm text-slate-600 dark:text-slate-300"
                              >
                                {agent.name || 'Unnamed Agent'}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step 5: Error */}
                  {step === 'error' && (
                    <div className="flex flex-col items-center justify-center py-8">
                      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/30">
                        <AlertTriangle className="h-8 w-8 text-red-600 dark:text-red-400" />
                      </div>
                      <h3 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
                        Import Failed
                      </h3>
                      <p className="mt-2 text-center text-sm text-red-600 dark:text-red-400">
                        {error || 'An unexpected error occurred while importing the agent.'}
                      </p>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="flex items-center justify-end gap-3 border-t border-sky-200 px-6 py-4 dark:border-slate-700">
                  {step === 'input' && (
                    <>
                      <button
                        onClick={handleClose}
                        className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={() => handleFetchPreview()}
                        disabled={loading || !importUrl.trim()}
                        className="flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-600 dark:hover:bg-sky-500"
                      >
                        {loading ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Loading...
                          </>
                        ) : (
                          <>
                            <Download className="h-4 w-4" />
                            Preview Agent
                          </>
                        )}
                      </button>
                    </>
                  )}

                  {step === 'preview' && (
                    <>
                      <button
                        onClick={handleBack}
                        className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        Back
                      </button>
                      <button
                        onClick={handleConfirmImport}
                        disabled={!riskAcknowledged}
                        className="flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-600 dark:hover:bg-sky-500"
                        title={
                          !riskAcknowledged
                            ? 'Please acknowledge the security warning above'
                            : undefined
                        }
                      >
                        <Download className="h-4 w-4" />
                        Confirm Import
                      </button>
                    </>
                  )}

                  {step === 'success' && (
                    <button
                      onClick={handleClose}
                      className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 dark:bg-sky-600 dark:hover:bg-sky-500"
                    >
                      Done
                    </button>
                  )}

                  {step === 'error' && (
                    <>
                      <button
                        onClick={handleClose}
                        className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        Close
                      </button>
                      <button
                        onClick={handleRetry}
                        className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 dark:bg-sky-600 dark:hover:bg-sky-500"
                      >
                        Try Again
                      </button>
                    </>
                  )}
                </div>
              </Dialog.Panel>
            </Transition.Child>
          </div>
        </div>
      </Dialog>
    </Transition>
  );
}
