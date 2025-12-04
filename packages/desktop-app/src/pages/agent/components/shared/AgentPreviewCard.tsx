import { useMemo } from 'react';

import type { AgentConfig } from '@aglit-ai/types';
import { DEFAULT_DESKTOP_APP_PROFILE_IDS } from '@aglit-ai/types/defaults/desktop-app-profiles';
import {
  AlertTriangle,
  Bot,
  Clock,
  Globe,
  Monitor,
  MonitorPlay,
  Shield,
  ShieldAlert,
  Terminal,
  Wrench,
} from 'lucide-react';

interface AgentPreviewCardProps {
  /** The agent configuration to preview */
  agent: AgentConfig;
  /** Optional: Show the full warning banner (default: true) */
  showWarningBanner?: boolean;
  /** Optional: Custom class name for the container */
  className?: string;
}

interface SecuritySummary {
  mode: 'real-machine' | 'unknown';
  hasBrowserProfile: boolean;
  hasTerminalProfile: boolean;
  hasRemoteAccess: boolean;
  hasApiKeys: boolean;
  toolCount: number;
  autoExecuteCount: number;
  desktopProfileLabel: string;
  desktopProfileIsDefault: boolean;
}

function getSecuritySummary(agent: AgentConfig): SecuritySummary {
  const securityConfig = agent.securityConfig;
  const toolContexts = agent.toolIdToAgentSpecificToolContext || {};

  // Count tools with auto-execute enabled
  let autoExecuteCount = 0;
  for (const context of Object.values(toolContexts)) {
    if (context?.autoExecute) {
      autoExecuteCount++;
    }
  }

  return {
    mode: securityConfig?.mode || 'unknown',
    hasBrowserProfile: !!securityConfig?.browserProfileId,
    hasTerminalProfile: !!securityConfig?.terminalProfileId,
    hasRemoteAccess: agent.remoteMcpEnabled || agent.remotePublicChatEnabled || false,
    hasApiKeys: false, // API keys are stored separately, not in agent config
    toolCount: agent.toolIds?.length || 0,
    autoExecuteCount,
    desktopProfileLabel:
      (securityConfig?.desktopAppProfileId || DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP) ===
      DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
        ? 'All apps & desktop'
        : 'Custom profile',
    desktopProfileIsDefault:
      (securityConfig?.desktopAppProfileId || DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP) ===
      DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  };
}

function SecurityModeIcon({ mode }: { mode: SecuritySummary['mode'] }) {
  switch (mode) {
    case 'real-machine':
      return <ShieldAlert className="h-4 w-4 text-amber-500" />;
    default:
      return <Shield className="h-4 w-4 text-neutral-400" />;
  }
}

function SecurityModeLabel({ mode }: { mode: SecuritySummary['mode'] }) {
  switch (mode) {
    case 'real-machine':
      return <span className="text-amber-600 dark:text-amber-400">Real Machine</span>;
    default:
      return <span className="text-neutral-500 dark:text-neutral-400">Not configured</span>;
  }
}

/**
 * Warning banner displayed at the top of the agent preview.
 * Alerts users about the risks of importing agents from untrusted sources.
 */
function TrustWarningBanner() {
  return (
    <div className="rounded-lg border border-red-300 bg-red-50 p-4 dark:border-red-800 dark:bg-red-950/50">
      <div className="flex gap-3">
        <AlertTriangle className="h-5 w-5 flex-shrink-0 text-red-600 dark:text-red-400" />
        <div className="flex-1">
          <h4 className="text-sm font-semibold text-red-800 dark:text-red-200">
            Security Warning: Only import agents from sources you trust
          </h4>
          <div className="mt-2 space-y-2 text-sm text-red-700 dark:text-red-300">
            <p>
              Agents can execute code and access your computer's resources. An untrusted agent
              could:
            </p>
            <ul className="ml-4 list-disc space-y-1">
              <li>Access, modify, or delete files on your computer</li>
              <li>Execute shell commands with your user permissions</li>
              <li>Browse the web and interact with websites on your behalf</li>
              <li>Access sensitive data including credentials and API keys</li>
              <li>Make network requests to external services</li>
            </ul>
            <p className="font-medium">
              Proceed only if you trust the source of this agent and have reviewed its configuration
              below.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Displays a preview of a tool with its name and optional auto-execute warning.
 */
function ToolPreviewItem({ toolId, autoExecute }: { toolId: string; autoExecute?: boolean }) {
  // Format tool ID for display (remove provider prefix, humanize)
  const displayName = toolId
    .replace(/^[^:]+:/, '') // Remove provider prefix (e.g., "browser:")
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());

  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800/50">
      <div className="flex items-center gap-2 truncate">
        <Wrench className="h-3.5 w-3.5 flex-shrink-0 text-neutral-400" />
        <span className="truncate text-sm text-neutral-700 dark:text-neutral-200">
          {displayName}
        </span>
      </div>
      {autoExecute && (
        <span className="flex-shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
          Auto-execute
        </span>
      )}
    </div>
  );
}

/**
 * AgentPreviewCard displays a comprehensive preview of an agent's configuration
 * before importing. Includes a security warning banner and details about the
 * agent's name, description, tools, and security settings.
 */
export function AgentPreviewCard({
  agent,
  showWarningBanner = true,
  className = '',
}: AgentPreviewCardProps) {
  const securitySummary = useMemo(() => getSecuritySummary(agent), [agent]);
  const toolContexts = agent.toolIdToAgentSpecificToolContext || {};

  // Get the first 10 tools for preview, with a "and X more" indicator
  const displayTools = agent.toolIds?.slice(0, 10) || [];
  const remainingToolCount = Math.max(0, (agent.toolIds?.length || 0) - 10);

  return (
    <div className={`space-y-4 ${className}`}>
      {showWarningBanner && <TrustWarningBanner />}

      {/* Agent Identity Section */}
      <div className="rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-700 dark:bg-neutral-900">
        <div className="flex items-start gap-4">
          {/* Agent Icon */}
          <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-sky-400 to-blue-600">
            {agent.picture ? (
              <img
                src={agent.picture}
                alt=""
                className="h-full w-full rounded-xl object-cover"
                onError={e => {
                  // Fallback to Bot icon if image fails to load
                  (e.target as HTMLImageElement).style.display = 'none';
                }}
              />
            ) : (
              <Bot className="h-6 w-6 text-white" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <h3 className="text-lg font-semibold text-neutral-900 dark:text-white">
              {agent.name || 'Unnamed Agent'}
            </h3>
            {agent.shortDescription && (
              <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-300">
                {agent.shortDescription}
              </p>
            )}
            {agent.categories && agent.categories.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {agent.categories.map(category => (
                  <span
                    key={category}
                    className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300"
                  >
                    {category}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Security Settings Section */}
      <div className="rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-700 dark:bg-neutral-900">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-white">
          <Shield className="h-4 w-4" />
          Security Configuration
        </h4>

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {/* Execution Mode */}
          <div className="flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800/50">
            <SecurityModeIcon mode={securitySummary.mode} />
            <div>
              <div className="text-xs text-neutral-500 dark:text-neutral-400">Execution Mode</div>
              <div className="text-sm font-medium">
                <SecurityModeLabel mode={securitySummary.mode} />
              </div>
            </div>
          </div>

          {/* Browser Profile */}
          <div className="flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800/50">
            <Globe
              className={`h-4 w-4 ${securitySummary.hasBrowserProfile ? 'text-blue-500' : 'text-neutral-400'}`}
            />
            <div>
              <div className="text-xs text-neutral-500 dark:text-neutral-400">Browser Profile</div>
              <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                {securitySummary.hasBrowserProfile ? 'Configured' : 'Default'}
              </div>
            </div>
          </div>

          {/* Terminal Profile */}
          <div className="flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800/50">
            <Terminal
              className={`h-4 w-4 ${securitySummary.hasTerminalProfile ? 'text-purple-500' : 'text-neutral-400'}`}
            />
            <div>
              <div className="text-xs text-neutral-500 dark:text-neutral-400">Terminal Profile</div>
              <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                {securitySummary.hasTerminalProfile ? 'Configured' : 'Default'}
              </div>
            </div>
          </div>

          {/* Desktop/App Profile */}
          <div className="flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800/50">
            <Monitor
              className={`h-4 w-4 ${securitySummary.desktopProfileIsDefault ? 'text-neutral-400' : 'text-emerald-500'}`}
            />
            <div>
              <div className="text-xs text-neutral-500 dark:text-neutral-400">Desktop & App Profile</div>
              <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                {securitySummary.desktopProfileLabel}
              </div>
            </div>
          </div>

          {/* Remote Access */}
          <div className="flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800/50">
            <MonitorPlay
              className={`h-4 w-4 ${securitySummary.hasRemoteAccess ? 'text-orange-500' : 'text-neutral-400'}`}
            />
            <div>
              <div className="text-xs text-neutral-500 dark:text-neutral-400">Remote Access</div>
              <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                {securitySummary.hasRemoteAccess ? (
                  <span className="text-orange-600 dark:text-orange-400">Enabled</span>
                ) : (
                  'Disabled'
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Auto-execute Warning */}
        {securitySummary.autoExecuteCount > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-950/30">
            <Clock className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="text-sm text-amber-700 dark:text-amber-300">
              <span className="font-medium">{securitySummary.autoExecuteCount} tool(s)</span> are
              configured to auto-execute without approval. These tools will run immediately when
              invoked by the agent.
            </div>
          </div>
        )}
      </div>

      {/* Tools Section */}
      <div className="rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-700 dark:bg-neutral-900">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-white">
          <Wrench className="h-4 w-4" />
          Tools ({securitySummary.toolCount})
        </h4>

        {displayTools.length > 0 ? (
          <div className="mt-3 space-y-2">
            {displayTools.map(toolId => (
              <ToolPreviewItem
                key={toolId}
                toolId={toolId}
                autoExecute={toolContexts[toolId]?.autoExecute}
              />
            ))}
            {remainingToolCount > 0 && (
              <div className="text-center text-sm text-neutral-500 dark:text-neutral-400">
                and {remainingToolCount} more tool{remainingToolCount > 1 ? 's' : ''}...
              </div>
            )}
          </div>
        ) : (
          <p className="mt-3 text-sm text-neutral-500 dark:text-neutral-400">
            No tools configured for this agent.
          </p>
        )}
      </div>

      {/* Additional Info */}
      {(agent.provider || agent.model || agent.toolTimeoutSeconds) && (
        <div className="rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-700 dark:bg-neutral-900">
          <h4 className="text-sm font-semibold text-neutral-900 dark:text-white">
            Additional Settings
          </h4>
          <div className="mt-3 space-y-2 text-sm">
            {agent.provider && (
              <div className="flex items-center justify-between">
                <span className="text-neutral-500 dark:text-neutral-400">Default Provider</span>
                <span className="font-medium text-neutral-700 dark:text-neutral-200">
                  {agent.provider.charAt(0).toUpperCase() + agent.provider.slice(1)}
                </span>
              </div>
            )}
            {agent.model && (
              <div className="flex items-center justify-between">
                <span className="text-neutral-500 dark:text-neutral-400">Default Model</span>
                <span className="font-medium text-neutral-700 dark:text-neutral-200">
                  {agent.model}
                </span>
              </div>
            )}
            {agent.toolTimeoutSeconds && (
              <div className="flex items-center justify-between">
                <span className="text-neutral-500 dark:text-neutral-400">Tool Timeout</span>
                <span className="font-medium text-neutral-700 dark:text-neutral-200">
                  {agent.toolTimeoutSeconds} seconds
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export { TrustWarningBanner };
