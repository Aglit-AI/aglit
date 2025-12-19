import type { CSSProperties } from 'react';
import { useCallback, useEffect, useState } from 'react';

import {
  BrowserSecurityCard,
  DesktopAppSecurityCard,
  TerminalSecurityCard,
} from '@aglit-ai/shared-ui';
import type {
  ManagedBrowserProfileDefinition,
  ManagedDesktopAppProfileDefinition,
  ManagedTerminalProfileDefinition,
  Provider,
} from '@aglit-ai/types';
import {
  MANAGED_BROWSER_PROFILES,
  MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS,
  MANAGED_TERMINAL_PROFILES,
  getProviderLogoFile,
} from '@aglit-ai/types';
import { Switch } from '@headlessui/react';
import { Bot, Download, Shield } from 'lucide-react';

import { getAssetPath } from '../../../utils/assets';
import { Dialog } from '../../Dialog';
import { stripPastedTags } from '../PastedContentInput';
import type { ToolSummaryItem } from '../shared/ToolSummaryRow';
import { ToolSummaryList } from '../shared/ToolSummaryRow';

/**
 * Get browser profile settings by ID
 */
function getBrowserProfileSettings(
  profileId: string | undefined
): ManagedBrowserProfileDefinition | null {
  if (!profileId) return null;
  return (
    MANAGED_BROWSER_PROFILES.find((p: ManagedBrowserProfileDefinition) => p.id === profileId) ??
    null
  );
}

/**
 * Get terminal profile settings by ID
 */
function getTerminalProfileSettings(
  profileId: string | undefined
): ManagedTerminalProfileDefinition | null {
  if (!profileId) return null;
  return (
    MANAGED_TERMINAL_PROFILES.find((p: ManagedTerminalProfileDefinition) => p.id === profileId) ??
    null
  );
}

/**
 * Get desktop app profile settings by ID
 */
function getDesktopAppProfileSettings(
  profileId: string | undefined
): ManagedDesktopAppProfileDefinition | null {
  if (!profileId) return null;
  return (
    MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS.find(
      (p: ManagedDesktopAppProfileDefinition) => p.id === profileId
    ) ?? null
  );
}

export type ChatSessionSettingsTab = 'details' | 'session' | 'tools' | 'profiles';
/** @deprecated Use ChatSessionSettingsTab instead */
export type ChatConfigSection = 'session' | 'tools' | 'profiles';

export interface SessionConfigSummary {
  /** Display label for the provider (e.g., "Google", "Anthropic") */
  provider: string | null;
  /** Raw provider type for logo lookup (e.g., "gemini", "claude") */
  providerRaw: Provider | null;
  model: string | null;
  visionProvider: string | null;
  visionProviderRaw: Provider | null;
  visionModel: string | null;
  agentVersion: string | null;
  agentName: string | null;
}

/** Full profile data for security display */
export interface ProfileSecurityData {
  id?: string;
  name?: string;
  description?: string;
  allowedOrigins?: string[];
  allowedCommands?: string[];
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  allowedAppIds?: string[];
}

interface SessionProfilesSummary {
  browserProfileId?: string;
  terminalProfileId?: string;
  desktopAppProfileId?: string;
  /** Full browser profile data (when available) */
  browserProfile?: ProfileSecurityData;
  /** Full terminal profile data (when available) */
  terminalProfile?: ProfileSecurityData;
  /** Full desktop app profile data (when available) */
  desktopAppProfile?: ProfileSecurityData;
}

interface ChatSessionSettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  activeTab: ChatSessionSettingsTab;
  onTabChange: (tab: ChatSessionSettingsTab) => void;
  sessionId?: string | null;
  exportJson: string | null;
  onDownloadExport: () => void;
  sessionConfigSummary: SessionConfigSummary;
  /** @deprecated No longer used - tabs are flattened */
  configSection?: ChatConfigSection;
  /** @deprecated No longer used - tabs are flattened */
  onConfigSectionChange?: (section: ChatConfigSection) => void;
  toolSummary: ToolSummaryItem[];
  sessionProfiles: SessionProfilesSummary;
  autoApproveTools: boolean;
  onAutoApproveChange: (value: boolean) => void;
  allowAgentViewUserActions: boolean;
  onAgentViewUserActionsChange: (value: boolean) => void;
  /** Show hidden/thought messages for debugging */
  showHiddenMessages: boolean;
  onShowHiddenMessagesChange: (value: boolean) => void;
  onCloseResources?: () => void;
  closeResourcesLoading?: boolean;
  /** Current chat title for inline editing */
  chatTitle?: string;
  /** Callback to save the new chat title */
  onSaveChatTitle?: (title: string) => Promise<void>;
  /** Whether the rename operation is in progress */
  renameSaving?: boolean;
  onDeleteChat?: () => void;
  deleteDisabled?: boolean;
  /** Callback to navigate to a browser profile page */
  onNavigateToBrowserProfile?: (profileId: string) => void;
  /** Callback to navigate to a terminal profile page */
  onNavigateToTerminalProfile?: (profileId: string) => void;
  /** Callback when a tool row is clicked */
  onToolClick?: (toolId: string) => void;
}

export function ChatSessionSettingsDialog({
  isOpen,
  onClose,
  activeTab,
  onTabChange,
  sessionId,
  exportJson,
  onDownloadExport,
  sessionConfigSummary,
  toolSummary,
  sessionProfiles,
  autoApproveTools,
  onAutoApproveChange,
  allowAgentViewUserActions,
  onAgentViewUserActionsChange,
  showHiddenMessages,
  onShowHiddenMessagesChange,
  onCloseResources,
  closeResourcesLoading = false,
  chatTitle,
  onSaveChatTitle,
  renameSaving = false,
  onDeleteChat,
  deleteDisabled = false,
  onNavigateToBrowserProfile: _onNavigateToBrowserProfile,
  onNavigateToTerminalProfile: _onNavigateToTerminalProfile,
  onToolClick,
}: ChatSessionSettingsDialogProps) {
  // Suppress unused variable warnings - these may be used in future iterations
  void _onNavigateToBrowserProfile;
  void _onNavigateToTerminalProfile;
  const tabs: { id: ChatSessionSettingsTab; label: string }[] = [
    { id: 'details', label: 'Details' },
    { id: 'tools', label: 'Tools' },
    { id: 'profiles', label: 'Security' },
  ];

  const displaySessionId = sessionId ?? 'Unavailable';

  // Local state for chat title editing
  const [localTitle, setLocalTitle] = useState(stripPastedTags(chatTitle ?? ''));
  const [titleDirty, setTitleDirty] = useState(false);

  // Sync local title when chatTitle prop changes (e.g., after save)
  useEffect(() => {
    if (!titleDirty) {
      setLocalTitle(stripPastedTags(chatTitle ?? ''));
    }
  }, [chatTitle, titleDirty]);

  const handleTitleChange = useCallback((value: string) => {
    setLocalTitle(value);
    setTitleDirty(true);
  }, []);

  const handleSaveTitle = useCallback(async () => {
    if (!onSaveChatTitle || !localTitle.trim()) return;
    await onSaveChatTitle(localTitle.trim());
    setTitleDirty(false);
  }, [onSaveChatTitle, localTitle]);

  const handleAutoApproveChange = (nextValue: boolean) => {
    onAutoApproveChange(nextValue);
  };

  const handleAgentViewActionsChange = (nextValue: boolean) => {
    onAgentViewUserActionsChange(nextValue);
  };

  const handleShowHiddenMessagesChange = (nextValue: boolean) => {
    onShowHiddenMessagesChange(nextValue);
  };

  const agentModeSwitchStyle: CSSProperties | undefined = autoApproveTools
    ? { backgroundSize: '200% 200%', animation: 'assistant-shimmer 3s linear infinite' }
    : undefined;

  const renderDetailsTab = () => (
    <div className="space-y-3 text-sm text-slate-200">
      {/* Chat name field */}
      {onSaveChatTitle ? (
        <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
          <div className="px-3 py-2 border-b border-slate-800/50">
            <p className="text-sm font-semibold text-slate-100">Chat name</p>
          </div>
          <div className="px-3 py-2 flex items-center gap-2">
            <input
              type="text"
              value={localTitle}
              onChange={e => handleTitleChange(e.target.value)}
              disabled={renameSaving}
              placeholder="Name this chat"
              className="flex-1 rounded-md border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 disabled:opacity-60"
            />
            {titleDirty && localTitle.trim() ? (
              <button
                type="button"
                onClick={() => void handleSaveTitle()}
                disabled={renameSaving}
                className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
              >
                {renameSaving ? 'Saving…' : 'Save'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Agent Mode and See your actions - side by side cards */}
      <div className="grid grid-cols-2 gap-3">
        {/* Agent Mode Card */}
        <div
          className={`rounded-lg border overflow-hidden transition-all ${
            autoApproveTools
              ? 'border-sky-400/40 bg-gradient-to-br from-sky-950/50 to-slate-900/70 shadow-[0_0_20px_rgba(56,189,248,0.15)]'
              : 'border-slate-800/70 bg-slate-900/70'
          }`}
        >
          <div className="px-3 py-3 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold text-sky-300">Agent Mode</p>
              <Switch
                checked={autoApproveTools}
                onChange={handleAutoApproveChange}
                className={`relative inline-flex h-5 w-11 items-center rounded-full transition ${
                  autoApproveTools
                    ? 'bg-gradient-to-r from-sky-500 via-emerald-400 to-sky-500 shadow-[0_0_16px_rgba(56,189,248,0.45)]'
                    : 'bg-slate-600/80'
                }`}
                style={agentModeSwitchStyle}
              >
                <span className="sr-only">Agent Mode</span>
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                    autoApproveTools
                      ? 'translate-x-6 shadow-[0_0_10px_rgba(94,234,212,0.6)]'
                      : 'translate-x-1'
                  }`}
                />
              </Switch>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Auto-approve tool calls for autonomous operation
            </p>
          </div>
        </div>

        {/* See your actions Card */}
        <div
          className={`rounded-lg border overflow-hidden transition-all ${
            allowAgentViewUserActions
              ? 'border-emerald-400/40 bg-gradient-to-br from-emerald-950/50 to-slate-900/70'
              : 'border-slate-800/70 bg-slate-900/70'
          }`}
        >
          <div className="px-3 py-3 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold text-slate-100">See your actions</p>
              <Switch
                checked={allowAgentViewUserActions}
                onChange={handleAgentViewActionsChange}
                className={`relative inline-flex h-5 w-10 items-center rounded-full transition ${
                  allowAgentViewUserActions ? 'bg-emerald-500/80' : 'bg-slate-600/80'
                }`}
              >
                <span className="sr-only">Let agent see your actions</span>
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                    allowAgentViewUserActions ? 'translate-x-5' : 'translate-x-1'
                  }`}
                />
              </Switch>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Agent can observe your interactions when you interact with a live stream
            </p>
          </div>
        </div>
      </div>

      {/* Debug: Show hidden messages + Close Resources - side by side cards */}
      <div className="grid grid-cols-2 gap-3">
        {/* Show hidden messages Card */}
        <div
          className={`rounded-lg border overflow-hidden transition-all ${
            showHiddenMessages
              ? 'border-amber-400/40 bg-gradient-to-br from-amber-950/50 to-slate-900/70'
              : 'border-slate-800/70 bg-slate-900/70'
          }`}
        >
          <div className="px-3 py-3 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold text-slate-100">Show hidden messages</p>
              <Switch
                checked={showHiddenMessages}
                onChange={handleShowHiddenMessagesChange}
                className={`relative inline-flex h-5 w-10 items-center rounded-full transition ${
                  showHiddenMessages ? 'bg-amber-500/80' : 'bg-slate-600/80'
                }`}
              >
                <span className="sr-only">Show hidden messages</span>
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                    showHiddenMessages ? 'translate-x-5' : 'translate-x-1'
                  }`}
                />
              </Switch>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Expand thought/internal messages for debugging
            </p>
          </div>
        </div>

        {/* Close Resources Card */}
        {onCloseResources ? (
          <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
            <div className="px-3 py-3 flex flex-col gap-2 h-full">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-slate-100">Close resources</p>
                <button
                  type="button"
                  onClick={onCloseResources}
                  disabled={closeResourcesLoading}
                  className="rounded-md border border-slate-600/70 bg-slate-800/70 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-sky-400/40 hover:bg-slate-700/70 disabled:opacity-60"
                >
                  {closeResourcesLoading ? 'Closing…' : 'Close'}
                </button>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Close browsers, terminals, and other session resources
              </p>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden opacity-50">
            <div className="px-3 py-3 flex flex-col gap-2 h-full">
              <p className="text-sm font-semibold text-slate-100">Close resources</p>
              <p className="text-xs text-slate-400 leading-relaxed">No active resources to close</p>
            </div>
          </div>
        )}
      </div>

      {/* Compact session info */}
      <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
        {/* Agent + Version row */}
        <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800/50">
          <span className="text-slate-400">Agent</span>
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-cyan-400" />
            <span className="font-semibold text-slate-100">
              {sessionConfigSummary.agentName ?? 'Agent'}
            </span>
            {sessionConfigSummary.agentVersion && (
              <span className="text-xs text-slate-500 font-mono">
                v{sessionConfigSummary.agentVersion}
              </span>
            )}
          </div>
        </div>
        {/* Provider + Model row */}
        <div className="flex flex-col border-b border-slate-800/50">
          <div className="flex items-center justify-between px-3 py-2">
            <span className="text-slate-400">Chat AI Provider</span>
            <div className="flex items-center gap-2">
              {sessionConfigSummary.providerRaw && (
                <div className="h-4 w-4 rounded bg-white/90 p-0.5 flex items-center justify-center">
                  <img
                    src={getAssetPath(getProviderLogoFile(sessionConfigSummary.providerRaw))}
                    alt={sessionConfigSummary.provider ?? 'Provider'}
                    className="h-full w-full object-contain"
                  />
                </div>
              )}
              <span className="font-semibold text-slate-100">
                {sessionConfigSummary.provider ?? 'Unknown'}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-sm text-slate-300 truncate max-w-[200px]">
                {sessionConfigSummary.model ?? 'Not recorded'}
              </span>
            </div>
          </div>
          <div className="flex items-center justify-between px-3 py-2">
            <span className="text-slate-400">Vision AI Provider</span>
            <div className="flex items-center gap-2">
              {sessionConfigSummary.visionProviderRaw && (
                <div className="h-4 w-4 rounded bg-white/90 p-0.5 flex items-center justify-center">
                  <img
                    src={getAssetPath(getProviderLogoFile(sessionConfigSummary.visionProviderRaw))}
                    alt={sessionConfigSummary.visionProvider ?? 'Vision provider'}
                    className="h-full w-full object-contain"
                  />
                </div>
              )}
              <span className="font-semibold text-slate-100">
                {sessionConfigSummary.visionProvider ?? 'Unknown'}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-sm text-slate-300 truncate max-w-[200px]">
                {sessionConfigSummary.visionModel ?? 'Not recorded'}
              </span>
            </div>
          </div>
        </div>
        {/* Session ID row */}
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <span className="text-slate-400 shrink-0">Session ID</span>
          <div className="flex items-center gap-1 min-w-0">
            <code className="font-mono text-xs text-slate-100 truncate sm:truncate-none sm:whitespace-nowrap">
              {displaySessionId}
            </code>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(displaySessionId);
              }}
              className="shrink-0 text-slate-400 hover:text-sky-400 transition-colors p-1"
              title="Copy session ID"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>
      {/* Download and Delete buttons */}
      <div className="flex gap-2 mt-1">
        {exportJson ? (
          <button
            type="button"
            onClick={onDownloadExport}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700/70 bg-slate-900/70 px-3 py-2 text-sm font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-white flex-1 justify-center"
          >
            <Download size={16} />
            Download Transcript
          </button>
        ) : (
          <p className="text-sm text-slate-400 flex-1">Session data is not available to export.</p>
        )}
        {onDeleteChat ? (
          <button
            type="button"
            onClick={onDeleteChat}
            disabled={deleteDisabled}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/10 px-4 py-2 text-sm font-semibold text-rose-100 transition hover:bg-rose-500/20 disabled:opacity-60"
          >
            Delete
          </button>
        ) : null}
      </div>
    </div>
  );

  const renderToolsTab = () => (
    <div className="space-y-2 text-sm text-slate-200">
      <ToolSummaryList
        tools={toolSummary}
        filterInternal
        onToolClick={tool => onToolClick?.(tool.name)}
      />
    </div>
  );

  const renderSecurityTab = () => {
    // Use full profile data if available, otherwise fall back to managed profile lookup
    const browserProfileDef = getBrowserProfileSettings(sessionProfiles.browserProfileId);
    const terminalProfileDef = getTerminalProfileSettings(sessionProfiles.terminalProfileId);
    const desktopAppProfileDef = getDesktopAppProfileSettings(sessionProfiles.desktopAppProfileId);

    // Merge full profile data with managed profile definitions (full data takes precedence)
    const browserData = sessionProfiles.browserProfile ?? {
      name: browserProfileDef?.name,
      description: browserProfileDef?.description,
      allowedOrigins: browserProfileDef?.settings.securitySettings?.allowedOrigins,
    };
    const terminalData = sessionProfiles.terminalProfile ?? {
      name: terminalProfileDef?.name,
      description: terminalProfileDef?.description,
      allowedCommands: (terminalProfileDef?.settings.securitySettings as any)?.allowedCommands,
      allowedReadDirectories: (terminalProfileDef?.settings.securitySettings as any)
        ?.allowedReadDirectories,
      allowedWriteDirectories: (terminalProfileDef?.settings.securitySettings as any)
        ?.allowedWriteDirectories,
    };
    const desktopAppData = sessionProfiles.desktopAppProfile ?? {
      name: desktopAppProfileDef?.name,
      description: desktopAppProfileDef?.description,
      allowedAppIds: desktopAppProfileDef?.settings.securitySettings.allowedAppIds,
    };

    return (
      <div className="space-y-4 text-sm text-slate-200">
        {/* Header */}
        <div className="flex items-center gap-2 text-slate-400">
          <Shield className="h-4 w-4" />
          <span>Security configuration for this session</span>
        </div>

        <div className="space-y-3">
          {/* Browser Profile */}
          <BrowserSecurityCard
            name={browserData.name}
            description={browserData.description}
            allowedOrigins={browserData.allowedOrigins}
            variant="preview"
          />

          {/* Terminal Profile */}
          <TerminalSecurityCard
            name={terminalData.name}
            description={terminalData.description}
            allowedCommands={terminalData.allowedCommands}
            allowedReadDirectories={terminalData.allowedReadDirectories}
            allowedWriteDirectories={terminalData.allowedWriteDirectories}
            variant="preview"
          />

          {/* Desktop App Profile */}
          <DesktopAppSecurityCard
            name={desktopAppData.name}
            description={desktopAppData.description}
            allowedAppIds={desktopAppData.allowedAppIds}
            variant="preview"
          />
        </div>
      </div>
    );
  };

  const customHeader = (
    <div className="flex items-center justify-between px-4 sm:px-6 py-3 sm:py-4 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20 flex-shrink-0">
      <h2 className="text-lg sm:text-xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
        Settings
      </h2>
    </div>
  );

  return (
    <Dialog isOpen={isOpen} onClose={onClose} headerContent={customHeader} maxWidth="4xl">
      <div className="space-y-4">
        <div className="overflow-x-auto -mx-4 sm:-mx-8 px-4 sm:px-8">
          <div className="flex border-b border-slate-700 min-w-max">
            {tabs.map(tab => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onTabChange(tab.id)}
                  className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 whitespace-nowrap ${
                    isActive
                      ? 'text-sky-400 border-sky-400'
                      : 'text-slate-400 border-transparent hover:text-slate-200 hover:border-slate-600'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {activeTab === 'details' || activeTab === 'session' ? renderDetailsTab() : null}
        {activeTab === 'tools' ? renderToolsTab() : null}
        {activeTab === 'profiles' ? renderSecurityTab() : null}
      </div>
    </Dialog>
  );
}
