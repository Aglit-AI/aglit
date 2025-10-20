import { useMemo } from 'react';

import {
  AlertTriangle,
  ExternalLink,
  EyeOff,
  Key,
  Loader2,
  Monitor,
  Share2,
  TerminalSquare,
} from 'lucide-react';

import { UpgradePlanDialog } from '../../../../components/UpgradePlanDialog';

import type {
  GeneratedApiKey,
  PublishDialogTab,
  PublishPreference,
} from '../../../../hooks/useRemoteChatPublish';

interface PublishConfiguratorDialogProps {
  isPublished: boolean;
  domainStatus: 'idle' | 'running' | 'success' | 'error';
  statusMessage?: string;
  progress?: number;
  subscriptionTier?: string | null;
  publicChatUrl: string;
  onCopyUrl: () => void;
  onOpenUrl: () => void;
  copiedUrl: boolean;
  generatingApiKey: boolean;
  generatedApiKey: GeneratedApiKey | null;
  copiedGeneratedKey: boolean;
  generateError: string | null;
  onGenerateApiKey: () => void;
  onCopyGeneratedKey: () => void;
  chatPreferences: {
    showBrowserStream: boolean;
    showTerminalStream: boolean;
    showToolActivity: boolean;
  };
  requireApiKey: boolean;
  onTogglePreference: (preference: PublishPreference, value: boolean) => void;
  isPreferenceDisabled: (preference: PublishPreference) => boolean;
  publishError?: string | null;
  chatConfigError: string | null;
  activeTab: PublishDialogTab;
  onTabChange: (tab: PublishDialogTab) => void;
  remotePublicChatEnabled: boolean;
  anywhereEnabled: boolean;
  anywhereLoading: boolean;
  anywhereError?: string | null;
  anywhereDisplayUrl: string;
  copiedAnywhereUrl: boolean;
  updatingAnywhere: boolean;
  onToggleAnywhere: (enable: boolean) => void;
  onCopyAnywhereUrl: () => void;
  onOpenAnywhereUrl: () => void;
  onRefreshAnywhere: () => void;
}

function ToggleButton({
  value,
  onChange,
  disabled,
  ariaLabel,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label={ariaLabel}
      onClick={() => {
        if (!disabled) {
          onChange(!value);
        }
      }}
      disabled={disabled}
      className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors duration-200 ${
        value ? 'bg-blue-500' : 'bg-slate-600'
      } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-200 ${
          value ? 'translate-x-5' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

export function PublishConfiguratorDialog({
  isPublished,
  domainStatus,
  statusMessage,
  progress,
  subscriptionTier,
  publicChatUrl,
  onCopyUrl,
  onOpenUrl,
  copiedUrl,
  generatingApiKey,
  generatedApiKey,
  copiedGeneratedKey,
  generateError,
  onGenerateApiKey,
  onCopyGeneratedKey,
  chatPreferences,
  requireApiKey,
  onTogglePreference,
  isPreferenceDisabled,
  publishError,
  chatConfigError,
  activeTab,
  onTabChange,
  remotePublicChatEnabled,
  anywhereEnabled,
  anywhereLoading,
  anywhereError,
  anywhereDisplayUrl,
  copiedAnywhereUrl,
  updatingAnywhere,
  onToggleAnywhere,
  onCopyAnywhereUrl,
  onOpenAnywhereUrl,
  onRefreshAnywhere,
}: PublishConfiguratorDialogProps) {
  const preferenceBlocks = useMemo(
    () => [
      {
        key: 'showBrowserStream' as const,
        title: 'Show Browser Stream',
        description: 'Share the agent’s live browsing session with visitors.',
        icon: <Monitor className="h-4 w-4" />,
      },
      {
        key: 'showTerminalStream' as const,
        title: 'Show Terminal Stream',
        description: 'Expose command output as it happens.',
        icon: <TerminalSquare className="h-4 w-4" />,
      },
      {
        key: 'showToolActivity' as const,
        title: 'Show Tool Activity',
        description: 'Include tool executions within the timeline.',
        icon: <EyeOff className="h-4 w-4" />,
      },
    ],
    []
  );

  const tabs = useMemo(
    () => [
      { id: 'public' as const, label: 'Public Link' },
      { id: 'anywhere' as const, label: 'Anywhere Access' },
    ],
    []
  );

  const publicStatusContent = (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex flex-1 items-start gap-3">
            <span
              className={`mt-1 inline-flex h-3 w-3 rounded-full ${
                domainStatus === 'running'
                  ? 'animate-pulse bg-amber-400'
                  : isPublished
                    ? 'bg-emerald-500'
                    : 'bg-amber-500'
              }`}
            />
            <div>
              <p className="text-sm font-semibold text-white">
                {isPublished ? 'Public chat is live' : 'Public chat is not published'}
              </p>
              <p className="mt-1 text-xs text-slate-300/85">
                {isPublished
                  ? 'Visitors can open the public chat right now.'
                  : 'Publishing provisions a secure tunnel and reuses your configured tools.'}
              </p>
            </div>
          </div>
          <div className="text-xs text-slate-300/80">
            {subscriptionTier === 'free'
              ? (
                <div className="space-y-3 rounded-xl border border-amber-400/30 bg-amber-500/10 p-4">
                  <div className="flex items-center gap-2 font-semibold uppercase tracking-wide text-amber-100">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Free tier limitation
                  </div>
                  <p className="text-amber-100/90">
                    Free plans use rotating URLs. Upgrade for a fixed domain and faster provisioning.
                  </p>
                  <UpgradePlanDialog currentTier={subscriptionTier as any} size="sm" variant="primary">
                    Upgrade plan
                  </UpgradePlanDialog>
                </div>
              )
              : 'Your current plan keeps this shareable URL stable across restarts.'}
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">Public chat URL</p>
            <p className="mt-1 truncate font-mono text-sm text-white">
              {isPublished && publicChatUrl ? publicChatUrl : 'Publish to generate a shareable URL'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCopyUrl}
              disabled={!isPublished || !publicChatUrl}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Share2 className="h-3 w-3" />
              {copiedUrl ? 'Copied!' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={onOpenUrl}
              disabled={!isPublished || !publicChatUrl}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <ExternalLink className="h-3 w-3" />
              Open
            </button>
          </div>
        </div>
        <p className="mt-3 text-xs text-slate-400">
          Publishing reuses your agent’s existing tools and guardrails. Review these details before sharing the link.
        </p>
      </section>

      <section className="rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-white">Generate an API key</p>
            <p className="mt-1 text-xs text-slate-300/80">
              Need a key on hand? Create one instantly and copy it to your clipboard.
            </p>
          </div>
          <button
            type="button"
            onClick={onGenerateApiKey}
            disabled={generatingApiKey}
            className="inline-flex items-center gap-2 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {generatingApiKey ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Generating…</span>
              </>
            ) : (
              <>
                <Key className="h-3.5 w-3.5" />
                <span>Generate</span>
              </>
            )}
          </button>
        </div>
        {generateError ? <p className="text-xs text-rose-300/90">{generateError}</p> : null}
        {generatedApiKey ? (
          <div className="mt-3 space-y-2 rounded-xl border border-slate-700/50 bg-slate-950/75 p-4 font-mono text-xs text-slate-100">
            <div className="flex items-center justify-between gap-3">
              <span className="truncate">{generatedApiKey.key}</span>
              <button
                type="button"
                onClick={onCopyGeneratedKey}
                className="whitespace-nowrap rounded-md border border-slate-600/60 px-2 py-1 font-sans text-[11px] font-medium uppercase tracking-wide text-slate-200 transition hover:bg-slate-800/70"
              >
                {copiedGeneratedKey ? 'Copied!' : 'Copy'}
              </button>
            </div>
            <p className="text-[11px] text-slate-400">
              This key is named <span className="font-semibold">{generatedApiKey.name}</span>. Keep it safe—we only show it once.
            </p>
          </div>
        ) : (
          <p className="mt-3 text-[11px] text-slate-400">
            Keys are timestamped automatically. You can rotate or delete them from the API keys tab later.
          </p>
        )}
      </section>

      {domainStatus === 'running' ? (
        <div className="rounded-xl border border-slate-700/50 bg-slate-900/45 px-4 py-3 text-xs text-slate-200">
          <div>{statusMessage || 'Setting up secure public access…'}</div>
          {progress !== undefined ? (
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-800/60">
              <div className="h-full rounded-full bg-cyan-400 transition-all duration-300" style={{ width: `${progress}%` }} />
            </div>
          ) : null}
        </div>
      ) : null}
      {publishError ? (
        <div className="rounded-xl border border-rose-600/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          Failed to publish: {publishError}
        </div>
      ) : null}
    </div>
  );

  const publicPreferencesContent = (
    <div className="space-y-6">
      <section className="space-y-4 rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5">
        <div className="space-y-1">
          <p className="text-sm font-semibold text-white">Visibility settings</p>
          <p className="text-xs text-slate-300/80">
            Choose which live streams and activity are visible on the public chat experience.
          </p>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {preferenceBlocks.map(block => (
            <div
              key={block.key}
              className="flex items-start justify-between gap-4 rounded-xl border border-slate-700/50 bg-slate-900/35 px-4 py-3"
            >
              <div className="flex items-start gap-3">
                <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg border border-slate-600/40 text-slate-200">
                  {block.icon}
                </div>
                <div>
                  <p className="text-sm font-semibold text-white">{block.title}</p>
                  <p className="mt-1 text-xs text-slate-300/80">{block.description}</p>
                </div>
              </div>
              <ToggleButton
                value={chatPreferences[block.key]}
                onChange={value => onTogglePreference(block.key, value)}
                disabled={!isPublished || isPreferenceDisabled(block.key)}
                ariaLabel={`Toggle ${block.title}`}
              />
            </div>
          ))}
          <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-700/50 bg-slate-900/35 px-4 py-3 md:col-span-2">
            <div className="flex items-start gap-3">
              <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg border border-slate-600/40 text-slate-200">
                <Key className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-white">Require API key</p>
                <p className="mt-1 text-xs text-slate-300/80">
                  Enforce authentication before anyone can access this chat experience.
                </p>
              </div>
            </div>
            <ToggleButton
              value={requireApiKey}
              onChange={value => onTogglePreference('requireApiKey', value)}
              disabled={!isPublished || isPreferenceDisabled('requireApiKey')}
              ariaLabel="Toggle API key requirement"
            />
          </div>
        </div>
        {!isPublished ? (
          <p className="text-xs text-slate-400">
            Publish your chat to enable these viewer controls. Settings are saved automatically once toggled.
          </p>
        ) : null}
      </section>

      {chatConfigError ? (
        <p className="text-xs text-amber-300/90">{chatConfigError}</p>
      ) : null}
    </div>
  );

  const publicContent = (
    <div className="space-y-6">
      {publicStatusContent}
      {publicPreferencesContent}
    </div>
  );

  const anywhereContent = (
    <div className="space-y-5">
      <div className="rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300/80">
            <span
              className={`inline-flex h-2.5 w-2.5 rounded-full ${
                anywhereLoading || updatingAnywhere
                  ? 'bg-amber-400 animate-pulse'
                  : anywhereEnabled
                    ? 'bg-emerald-500'
                    : 'bg-slate-500'
              }`}
            />
            <span>
              {anywhereLoading || updatingAnywhere
                ? 'Updating status…'
                : anywhereEnabled
                  ? 'Anywhere Access enabled'
                  : 'Anywhere Access disabled'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {anywhereEnabled ? (
              <button
                type="button"
                onClick={() => onToggleAnywhere(false)}
                disabled={updatingAnywhere}
                className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Disable
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onToggleAnywhere(true)}
                disabled={updatingAnywhere}
                className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:bg-slate-600"
              >
                {updatingAnywhere ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Key className="h-4 w-4" />
                )}
                <span>{updatingAnywhere ? 'Updating…' : 'Enable Anywhere Access'}</span>
              </button>
            )}
          </div>
        </div>
        <p className="text-xs text-slate-300/80">
          {anywhereEnabled
            ? 'Share this signed link while the desktop app is running. Access requires your Google login.'
            : 'Enable Anywhere Access to open this agent from app.aglit.ai/chat without a public link.'}
        </p>
        {anywhereError ? (
          <p className="text-xs text-rose-300">{anywhereError}</p>
        ) : null}
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300/80">
          <Share2 className="h-3 w-3" />
          <span>Signed link</span>
          {anywhereLoading || updatingAnywhere ? (
            <Loader2 className="h-3 w-3 animate-spin text-slate-300" />
          ) : null}
        </div>
        <div className="rounded-lg border border-dashed border-slate-600/60 bg-slate-950/60 px-4 py-3 font-mono text-sm text-slate-100">
          {anywhereEnabled ? anywhereDisplayUrl : 'Enable Anywhere Access to generate a signed URL.'}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onCopyAnywhereUrl}
            disabled={!anywhereEnabled || anywhereLoading || updatingAnywhere}
            className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Share2 className="h-3 w-3" />
            {copiedAnywhereUrl ? 'Copied!' : 'Copy'}
          </button>
          <button
            type="button"
            onClick={onOpenAnywhereUrl}
            disabled={!anywhereEnabled || anywhereLoading || updatingAnywhere}
            className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <ExternalLink className="h-3 w-3" />
            Open
          </button>
          <button
            type="button"
            onClick={onRefreshAnywhere}
            disabled={anywhereLoading || updatingAnywhere}
            className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {anywhereLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
            <span>{anywhereLoading ? 'Refreshing…' : 'Refresh status'}</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-6 text-slate-200">
      <div className="flex flex-wrap items-center gap-2">
        {tabs.map(tab => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`rounded-full border px-3 py-1.5 text-sm font-semibold transition ${
                isActive
                  ? 'border-sky-400/80 bg-sky-500/20 text-white shadow-sm'
                  : 'border-transparent text-slate-300 hover:bg-slate-800/60'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'public' ? publicContent : anywhereContent}
    </div>
  );
}
