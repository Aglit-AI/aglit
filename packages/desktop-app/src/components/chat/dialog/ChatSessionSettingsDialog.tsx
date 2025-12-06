import { useCallback, useEffect, useState } from 'react';
import type { CSSProperties } from 'react';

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
} from '@aglit-ai/types';
import { Switch } from '@headlessui/react';
import { Bot, Download, Globe, Monitor, Terminal } from 'lucide-react';

import { getAssetPath } from '../../../utils/assets';
import { Dialog } from '../../Dialog';
import { stripPastedTags } from '../PastedContentInput';
import { ToolSummaryList } from '../shared/ToolSummaryRow';
import type { ToolSummaryItem } from '../shared/ToolSummaryRow';

const PROVIDER_LOGOS: Record<Provider, string> = {
  claude: getAssetPath('anthropic.png'),
  codex: getAssetPath('chat-gpt.png'),
  gemini: getAssetPath('google.png'),
  qwen: getAssetPath('qwen.png'),
  mock: getAssetPath('logo.png'),
};

/**
 * Get browser profile settings by ID
 */
function getBrowserProfileSettings(
  profileId: string | undefined
): ManagedBrowserProfileDefinition | null {
  if (!profileId) return null;
  return (
    MANAGED_BROWSER_PROFILES.find(
      (p: ManagedBrowserProfileDefinition) => p.id === profileId
    ) ?? null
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
    MANAGED_TERMINAL_PROFILES.find(
      (p: ManagedTerminalProfileDefinition) => p.id === profileId
    ) ?? null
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
  provider: string | null;
  model: string | null;
  agentVersion: string | null;
  agentName: string | null;
}

interface SessionProfilesSummary {
  browserProfileId?: string;
  terminalProfileId?: string;
  desktopAppProfileId?: string;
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
  onCloseResources,
  closeResourcesLoading = false,
  chatTitle,
  onSaveChatTitle,
  renameSaving = false,
  onDeleteChat,
  deleteDisabled = false,
  onNavigateToBrowserProfile,
  onNavigateToTerminalProfile,
}: ChatSessionSettingsDialogProps) {
  const tabs: { id: ChatSessionSettingsTab; label: string }[] = [
    { id: 'details', label: 'Details' },
    { id: 'session', label: 'Session' },
    { id: 'tools', label: 'Tools' },
    { id: 'profiles', label: 'Profiles' },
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

  const agentModeSwitchStyle: CSSProperties | undefined = autoApproveTools
    ? { backgroundSize: '200% 200%', animation: 'assistant-shimmer 3s linear infinite' }
    : undefined;

  const renderSettingsTab = () => (
    <div className="space-y-3">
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

      {/* Agent Mode and Let agent see your actions - combined row */}
      <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
        <div className="flex items-center justify-between px-3 py-2.5">
          <div className="flex items-center gap-3">
            <p className="assistant-text-glow text-sm font-semibold">Agent Mode</p>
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
          <div className="flex items-center gap-3">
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
        </div>
      </div>
    </div>
  );

  const renderSessionTab = () => (
    <div className="space-y-2 text-sm text-slate-200">
      <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
        <span className="text-slate-400 shrink-0">Session ID</span>
        <code className="font-mono text-xs text-slate-100 truncate flex-1 text-right">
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
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
            />
          </svg>
        </button>
      </div>
      <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
        <div className="flex items-center gap-2">
          <Bot className="h-4 w-4 text-cyan-400" />
          <span className="text-slate-400">Agent</span>
        </div>
        <span className="font-semibold text-slate-100">
          {sessionConfigSummary.agentName ?? 'Agent'}
        </span>
      </div>
      <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
        <div className="flex items-center gap-2">
          {sessionConfigSummary.provider &&
            PROVIDER_LOGOS[sessionConfigSummary.provider as Provider] && (
              <div className="h-4 w-4 rounded bg-white/90 p-0.5 flex items-center justify-center">
                <img
                  src={PROVIDER_LOGOS[sessionConfigSummary.provider as Provider]}
                  alt={sessionConfigSummary.provider}
                  className="h-full w-full object-contain"
                />
              </div>
            )}
          <span className="text-slate-400">Provider</span>
        </div>
        <span className="font-semibold text-slate-100">
          {sessionConfigSummary.provider ?? 'Unknown'}
        </span>
      </div>
      <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
        <span className="text-slate-400">Model</span>
        <span className="font-semibold text-slate-100">
          {sessionConfigSummary.model ?? 'Not recorded'}
        </span>
      </div>
      <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
        <span className="text-slate-400">Agent Version</span>
        <span className="font-semibold text-slate-100">
          {sessionConfigSummary.agentVersion ?? 'Not recorded'}
        </span>
      </div>
      {exportJson ? (
        <button
          type="button"
          onClick={onDownloadExport}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700/70 bg-slate-900/70 px-3 py-2 text-sm font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-white w-full justify-center mt-1"
        >
          <Download size={16} />
          Download Transcript
        </button>
      ) : (
        <p className="text-sm text-slate-400 mt-1">Session data is not available to export.</p>
      )}
    </div>
  );

  const renderToolsTab = () => (
    <div className="space-y-2 text-sm text-slate-200">
      <ToolSummaryList tools={toolSummary} filterInternal />
    </div>
  );

  const renderProfilesTab = () => {
    const browserProfile = getBrowserProfileSettings(sessionProfiles.browserProfileId);
    const terminalProfile = getTerminalProfileSettings(sessionProfiles.terminalProfileId);
    const desktopAppProfile = getDesktopAppProfileSettings(sessionProfiles.desktopAppProfileId);

    return (
      <div className="space-y-3 text-sm text-slate-200">
        {/* Browser Profile */}
        <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
          <button
            type="button"
            onClick={() =>
              sessionProfiles.browserProfileId &&
              onNavigateToBrowserProfile?.(sessionProfiles.browserProfileId)
            }
            disabled={!sessionProfiles.browserProfileId || !onNavigateToBrowserProfile}
            className="w-full px-3 py-2.5 flex items-center justify-between border-b border-slate-800/50 hover:bg-slate-800/30 disabled:hover:bg-transparent transition-colors"
          >
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-blue-400" />
              <span className="font-semibold text-slate-100">Browser Profile</span>
            </div>
            <span className="text-xs text-slate-400">
              {browserProfile?.name ?? sessionProfiles.browserProfileId ?? 'Not configured'}
            </span>
          </button>
          {browserProfile ? (
            <div className="px-3 py-2.5 space-y-2">
              {browserProfile.description && (
                <p className="text-xs text-slate-400">{browserProfile.description}</p>
              )}
              <div>
                <span className="text-xs text-blue-300/60 block mb-1.5">Allowed Origins:</span>
                {browserProfile.settings.securitySettings?.allowedOrigins &&
                browserProfile.settings.securitySettings.allowedOrigins.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {browserProfile.settings.securitySettings.allowedOrigins
                      .slice(0, 5)
                      .map((origin: string, idx: number) => (
                        <span
                          key={idx}
                          className="px-2 py-0.5 rounded bg-slate-700/50 text-xs text-blue-200/70 font-mono"
                        >
                          {origin}
                        </span>
                      ))}
                    {browserProfile.settings.securitySettings.allowedOrigins.length > 5 && (
                      <span className="px-2 py-0.5 rounded bg-slate-700/50 text-xs text-slate-400">
                        +{browserProfile.settings.securitySettings.allowedOrigins.length - 5} more
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="px-2 py-1 rounded bg-yellow-500/20 border border-yellow-400/30 text-xs text-yellow-200/80">
                    No restrictions (all websites)
                  </span>
                )}
              </div>
            </div>
          ) : !sessionProfiles.browserProfileId ? (
            <p className="px-3 py-2.5 text-xs text-slate-500">No browser profile selected</p>
          ) : (
            <p className="px-3 py-2.5 text-xs text-slate-500">Custom profile</p>
          )}
        </div>

        {/* Terminal Profile */}
        <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
          <button
            type="button"
            onClick={() =>
              sessionProfiles.terminalProfileId &&
              onNavigateToTerminalProfile?.(sessionProfiles.terminalProfileId)
            }
            disabled={!sessionProfiles.terminalProfileId || !onNavigateToTerminalProfile}
            className="w-full px-3 py-2.5 flex items-center justify-between border-b border-slate-800/50 hover:bg-slate-800/30 disabled:hover:bg-transparent transition-colors"
          >
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-green-400" />
              <span className="font-semibold text-slate-100">Terminal Profile</span>
            </div>
            <span className="text-xs text-slate-400">
              {terminalProfile?.name ?? sessionProfiles.terminalProfileId ?? 'Not configured'}
            </span>
          </button>
          {terminalProfile ? (
            <div className="px-3 py-2.5">
              {terminalProfile.description && (
                <p className="text-xs text-slate-400">{terminalProfile.description}</p>
              )}
            </div>
          ) : !sessionProfiles.terminalProfileId ? (
            <p className="px-3 py-2.5 text-xs text-slate-500">No terminal profile selected</p>
          ) : (
            <p className="px-3 py-2.5 text-xs text-slate-500">Custom profile</p>
          )}
        </div>

        {/* Desktop App Profile */}
        <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 overflow-hidden">
          <div className="px-3 py-2.5 flex items-center justify-between border-b border-slate-800/50">
            <div className="flex items-center gap-2">
              <Monitor className="h-4 w-4 text-purple-400" />
              <span className="font-semibold text-slate-100">Desktop App Profile</span>
            </div>
            <span className="text-xs text-slate-400">
              {desktopAppProfile?.name ?? sessionProfiles.desktopAppProfileId ?? 'Not configured'}
            </span>
          </div>
          {desktopAppProfile ? (
            <div className="px-3 py-2.5 space-y-2">
              {desktopAppProfile.description && (
                <p className="text-xs text-slate-400">{desktopAppProfile.description}</p>
              )}
              <div>
                <span className="text-xs text-purple-300/60 block mb-1.5">Allowed Apps:</span>
                {desktopAppProfile.settings.securitySettings?.allowedAppIds &&
                desktopAppProfile.settings.securitySettings.allowedAppIds.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {desktopAppProfile.settings.securitySettings.allowedAppIds
                      .slice(0, 5)
                      .map((appId: string, idx: number) => (
                        <span
                          key={idx}
                          className="px-2 py-0.5 rounded bg-slate-700/50 text-xs text-purple-200/70 font-mono"
                        >
                          {appId === '*' ? 'All Apps' : appId}
                        </span>
                      ))}
                    {desktopAppProfile.settings.securitySettings.allowedAppIds.length > 5 && (
                      <span className="px-2 py-0.5 rounded bg-slate-700/50 text-xs text-slate-400">
                        +{desktopAppProfile.settings.securitySettings.allowedAppIds.length - 5} more
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="px-2 py-1 rounded bg-yellow-500/20 border border-yellow-400/30 text-xs text-yellow-200/80">
                    No restrictions (all apps)
                  </span>
                )}
              </div>
            </div>
          ) : !sessionProfiles.desktopAppProfileId ? (
            <p className="px-3 py-2.5 text-xs text-slate-500">No desktop app profile selected</p>
          ) : (
            <p className="px-3 py-2.5 text-xs text-slate-500">Custom profile</p>
          )}
        </div>
      </div>
    );
  };

  const customHeader = (
    <div className="flex items-center justify-between px-4 sm:px-6 py-3 sm:py-4 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20 flex-shrink-0">
      <h2 className="text-lg sm:text-xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
        Settings
      </h2>
      <div className="flex items-center gap-2">
        {onCloseResources ? (
          <button
            type="button"
            onClick={onCloseResources}
            disabled={closeResourcesLoading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/70 bg-slate-900/70 px-2.5 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-white disabled:opacity-60"
          >
            {closeResourcesLoading ? 'Closing…' : 'Close Resources'}
          </button>
        ) : null}
        {onDeleteChat ? (
          <button
            type="button"
            onClick={onDeleteChat}
            disabled={deleteDisabled}
            className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/50 bg-rose-500/10 px-2.5 py-1.5 text-xs font-semibold text-rose-100 transition hover:bg-rose-500/20 disabled:opacity-60"
          >
            Delete
          </button>
        ) : null}
      </div>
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

        {activeTab === 'details' ? renderSettingsTab() : null}
        {activeTab === 'session' ? renderSessionTab() : null}
        {activeTab === 'tools' ? renderToolsTab() : null}
        {activeTab === 'profiles' ? renderProfilesTab() : null}
      </div>
    </Dialog>
  );
}
