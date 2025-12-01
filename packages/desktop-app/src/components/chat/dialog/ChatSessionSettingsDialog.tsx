import { Switch } from '@headlessui/react';
import { Check, Copy, Download } from 'lucide-react';

import { Dialog } from '../../Dialog';

export type ChatSessionSettingsTab = 'settings' | 'transcript' | 'configuration';
export type ChatConfigSection = 'session' | 'tools' | 'profiles';

export interface SessionConfigSummary {
  provider: string | null;
  model: string | null;
  agentVersion: string | null;
  agentName: string | null;
}

interface ToolSummaryItem {
  name: string;
  count: number;
}

interface SessionProfilesSummary {
  browserProfileId?: string;
  terminalProfileId?: string;
}

interface ChatSessionSettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  activeTab: ChatSessionSettingsTab;
  onTabChange: (tab: ChatSessionSettingsTab) => void;
  sessionId?: string | null;
  exportJson: string | null;
  copyStatus: 'idle' | 'copied' | 'error';
  onDownloadExport: () => void;
  onCopySessionId: () => void;
  sessionConfigSummary: SessionConfigSummary;
  configSection: ChatConfigSection;
  onConfigSectionChange: (section: ChatConfigSection) => void;
  toolSummary: ToolSummaryItem[];
  sessionProfiles: SessionProfilesSummary;
  autoApproveTools: boolean;
  onAutoApproveChange: (value: boolean) => void;
  allowAgentViewUserActions: boolean;
  onAgentViewUserActionsChange: (value: boolean) => void;
  onCloseResources?: () => void;
  closeResourcesLoading?: boolean;
  onRenameChat?: () => void;
  renameDisabled?: boolean;
  onDeleteChat?: () => void;
  deleteDisabled?: boolean;
}

export function ChatSessionSettingsDialog({
  isOpen,
  onClose,
  activeTab,
  onTabChange,
  sessionId,
  exportJson,
  copyStatus,
  onDownloadExport,
  onCopySessionId,
  sessionConfigSummary,
  configSection,
  onConfigSectionChange,
  toolSummary,
  sessionProfiles,
  autoApproveTools,
  onAutoApproveChange,
  allowAgentViewUserActions,
  onAgentViewUserActionsChange,
  onCloseResources,
  closeResourcesLoading = false,
  onRenameChat,
  renameDisabled = false,
  onDeleteChat,
  deleteDisabled = false,
}: ChatSessionSettingsDialogProps) {
  const tabs: { id: ChatSessionSettingsTab; label: string }[] = [
    { id: 'settings', label: 'Settings' },
    { id: 'transcript', label: 'Transcript' },
    { id: 'configuration', label: 'Configuration' },
  ];

  const configTabs: { id: ChatConfigSection; label: string }[] = [
    { id: 'session', label: 'Session' },
    { id: 'tools', label: 'Tools' },
    { id: 'profiles', label: 'Profiles' },
  ];

  const displaySessionId = sessionId ?? 'Unavailable';
  const hasSessionActions = Boolean(onCloseResources || onRenameChat || onDeleteChat);

  const handleAutoApproveChange = (nextValue: boolean) => {
    onAutoApproveChange(nextValue);
  };

  const handleAgentViewActionsChange = (nextValue: boolean) => {
    onAgentViewUserActionsChange(nextValue);
  };

  const renderSettingsTab = () => (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-800/70 bg-slate-900/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-base font-semibold text-slate-100">
              Auto approve tools for this session
            </p>
            <p className="text-sm text-slate-400">
              Automatically approve tool requests so the agent can continue without interruptions.
            </p>
          </div>
          <Switch
            checked={autoApproveTools}
            onChange={handleAutoApproveChange}
            className={`relative inline-flex h-7 w-14 items-center rounded-full transition ${
              autoApproveTools ? 'bg-emerald-500/80' : 'bg-slate-600/80'
            }`}
          >
            <span className="sr-only">Enable auto approval</span>
            <span
              className={`inline-block h-6 w-6 transform rounded-full bg-white shadow transition ${
                autoApproveTools ? 'translate-x-7' : 'translate-x-1'
              }`}
            />
          </Switch>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800/70 bg-slate-900/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-base font-semibold text-slate-100">Let agent see your actions</p>
            <p className="text-sm text-slate-400">
              Share manual clicks, typing, and terminal actions with the agent so it can learn from
              your intervention. Disable this before entering passwords or other secrets—the agent
              and conversation export will exclude those interactions when off.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Tip: keep this enabled during normal work so the agent can observe your workflows, but
              toggle it off temporarily whenever you need to enter credentials.
            </p>
          </div>
          <Switch
            checked={allowAgentViewUserActions}
            onChange={handleAgentViewActionsChange}
            className={`relative inline-flex h-7 w-14 items-center rounded-full transition ${
              allowAgentViewUserActions ? 'bg-emerald-500/80' : 'bg-slate-600/80'
            }`}
          >
            <span className="sr-only">Let agent see your actions</span>
            <span
              className={`inline-block h-6 w-6 transform rounded-full bg-white shadow transition ${
                allowAgentViewUserActions ? 'translate-x-7' : 'translate-x-1'
              }`}
            />
          </Switch>
        </div>
      </div>

      {hasSessionActions ? (
        <div className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">
            Session Actions
          </p>
          <div className="flex flex-wrap gap-3">
            {onCloseResources ? (
              <button
                type="button"
                onClick={onCloseResources}
                disabled={closeResourcesLoading}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700/70 bg-slate-900/70 px-4 py-2 text-sm font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-white disabled:opacity-60"
              >
                {closeResourcesLoading ? 'Closing…' : 'Close Resources'}
              </button>
            ) : null}
            {onRenameChat ? (
              <button
                type="button"
                onClick={onRenameChat}
                disabled={renameDisabled}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700/70 bg-slate-900/70 px-4 py-2 text-sm font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-white disabled:opacity-60"
              >
                Rename Chat
              </button>
            ) : null}
            {onDeleteChat ? (
              <button
                type="button"
                onClick={onDeleteChat}
                disabled={deleteDisabled}
                className="inline-flex items-center gap-2 rounded-lg border border-rose-500/50 bg-rose-500/10 px-4 py-2 text-sm font-semibold text-rose-100 transition hover:bg-rose-500/20 disabled:opacity-60"
              >
                Delete Chat
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );

  const renderTranscriptTab = () => (
    <div className="space-y-4 text-sm text-slate-200">
      <div className="space-y-2">
        <span className="text-xs font-semibold uppercase tracking-[0.2em] text-blue-200/70">
          Session ID
        </span>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex-1 rounded-lg border border-blue-400/20 bg-slate-950/60 px-3 py-2">
            <code className="block truncate font-mono text-sm text-blue-100/90">
              {displaySessionId}
            </code>
          </div>
          <button
            type="button"
            onClick={onCopySessionId}
            className={`inline-flex items-center gap-2 rounded-lg border border-blue-400/30 px-4 py-2 text-sm font-semibold transition-all ${
              copyStatus === 'copied'
                ? 'bg-emerald-500/20 text-emerald-200'
                : copyStatus === 'error'
                  ? 'bg-rose-500/20 text-rose-200'
                  : 'bg-slate-900/40 text-blue-100 hover:bg-slate-800/60'
            }`}
          >
            {copyStatus === 'copied' ? <Check size={16} /> : <Copy size={16} />}
            {copyStatus === 'copied'
              ? 'Copied!'
              : copyStatus === 'error'
                ? 'Copy Failed'
                : 'Copy Session ID'}
          </button>
        </div>
      </div>
      {exportJson ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onDownloadExport}
            className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-4 py-2 text-sm font-semibold text-white shadow-[0_0_20px_rgba(59,130,246,0.35)] hover:shadow-[0_0_32px_rgba(59,130,246,0.55)] transition-all"
          >
            <Download size={16} />
            Download JSON
          </button>
          <p className="text-xs text-blue-100/70">
            JSON includes messages, tool executions, and metadata for archival purposes.
          </p>
        </div>
      ) : (
        <p className="text-sm text-blue-100/80">Session data is not available to export.</p>
      )}
    </div>
  );

  const renderConfigurationTab = () => (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        {configTabs.map(tab => {
          const isActive = configSection === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onConfigSectionChange(tab.id)}
              className={`rounded-lg border px-3 py-1.5 text-sm font-semibold transition ${
                isActive
                  ? 'border-sky-400 bg-sky-500/10 text-sky-100'
                  : 'border-slate-700/70 text-slate-200 hover:border-sky-400/50 hover:text-sky-50'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {configSection === 'session' ? (
        <div className="space-y-2 text-sm text-slate-200">
          <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
            <span className="text-slate-400">Agent</span>
            <span className="font-semibold text-slate-100">
              {sessionConfigSummary.agentName ?? 'Agent'}
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
            <span className="text-slate-400">Provider</span>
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
        </div>
      ) : null}

      {configSection === 'tools' ? (
        <div className="space-y-2 text-sm text-slate-200">
          {toolSummary.length === 0 ? (
            <p className="text-slate-400">No tools have run in this session yet.</p>
          ) : (
            <div className="rounded-lg border border-slate-800/70 bg-slate-900/70">
              <ul className="divide-y divide-slate-800/70">
                {toolSummary.map(item => (
                  <li key={item.name} className="flex items-center justify-between px-3 py-2">
                    <span className="font-semibold text-slate-100">{item.name}</span>
                    <span className="text-xs text-slate-400">
                      {item.count} run{item.count === 1 ? '' : 's'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : null}

      {configSection === 'profiles' ? (
        <div className="space-y-2 text-sm text-slate-200">
          <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
            <span className="text-slate-400">Browser Profile</span>
            <span className="font-semibold text-slate-100">
              {sessionProfiles.browserProfileId ?? 'Not captured'}
            </span>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
            <span className="text-slate-400">Terminal Profile</span>
            <span className="font-semibold text-slate-100">
              {sessionProfiles.terminalProfileId ?? 'Not captured'}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Chat Settings" maxWidth="4xl">
      <div className="space-y-6">
        <div className="flex flex-wrap gap-2">
          {tabs.map(tab => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                className={`rounded-lg border px-4 py-2 text-sm font-semibold transition ${
                  isActive
                    ? 'border-sky-400 bg-sky-500/10 text-sky-100'
                    : 'border-slate-700/70 text-slate-200 hover:border-sky-400/50 hover:text-sky-50'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {activeTab === 'settings' ? renderSettingsTab() : null}
        {activeTab === 'transcript' ? renderTranscriptTab() : null}
        {activeTab === 'configuration' ? renderConfigurationTab() : null}
      </div>
    </Dialog>
  );
}
