import { useMemo } from 'react';

import { AlertTriangle, EyeOff, Key, Loader2 } from 'lucide-react';

import { UpgradePlanDialog } from '../../../../components/UpgradePlanDialog';
import type { GeneratedApiKey, PublishPreference } from '../../../../hooks/useRemoteChatPublish';

interface PublishConfiguratorDialogProps {
  isPublished: boolean;
  subscriptionTier?: string | null;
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
  chatConfigError: string | null;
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
  subscriptionTier,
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
  chatConfigError,
}: PublishConfiguratorDialogProps) {
  const preferenceBlocks = useMemo(
    () => [
      // Live stream toggles hidden for now
      // {
      //   key: 'showBrowserStream' as const,
      //   title: 'Show Browser',
      //   description: 'Share the agent's live browsing session with visitors.',
      //   icon: <Monitor className="h-4 w-4" />,
      // },
      // {
      //   key: 'showTerminalStream' as const,
      //   title: 'Show Terminal',
      //   description: 'Expose command output as it happens.',
      //   icon: <TerminalSquare className="h-4 w-4" />,
      // },
      {
        key: 'showToolActivity' as const,
        title: 'Show Tool Activity',
        description: 'Include tool executions within the timeline.',
        icon: <EyeOff className="h-4 w-4" />,
      },
    ],
    []
  );

  const publicContent = (
    <div className="space-y-5">
      {subscriptionTier === 'free' ? (
        <section className="space-y-2 rounded-2xl border border-amber-400/30 bg-amber-500/10 p-5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-100">
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>Free plan notice</span>
          </div>
          <p className="text-xs text-amber-100/90">
            Free links rotate occasionally. Upgrade to lock a custom domain and faster provisioning.
          </p>
          <UpgradePlanDialog currentTier={subscriptionTier as any} size="sm" variant="primary">
            Upgrade plan
          </UpgradePlanDialog>
        </section>
      ) : null}

      <section className="space-y-4 rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5">
        <div>
          <p className="text-sm font-semibold text-white">Visibility settings</p>
          <p className="mt-1 text-xs text-slate-300/80">
            Decide what visitors can see in the remote chat experience.
          </p>
        </div>
        <div className="grid gap-3 md:auto-rows-fr md:grid-cols-2">
          {preferenceBlocks.map(block => (
            <div
              key={block.key}
              className="flex h-full items-start justify-between gap-4 rounded-xl border border-slate-700/50 bg-slate-900/35 px-4 py-3"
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
          <div className="flex h-full items-start justify-between gap-4 rounded-xl border border-slate-700/50 bg-slate-900/35 px-4 py-3">
            <div className="flex items-start gap-3">
              <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg border border-slate-600/40 text-slate-200">
                <Key className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-white">Require API key</p>
                <p className="mt-1 text-xs text-slate-300/80">
                  Gate the remote chat behind a key you control.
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
            Publish first to unlock these switches. Updates save instantly.
          </p>
        ) : null}
        {chatConfigError ? <p className="text-xs text-amber-300/90">{chatConfigError}</p> : null}
      </section>

      <section className="space-y-3 rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-white">Generate an API key</p>
            <p className="text-xs text-slate-300/80">
              Create a scoped key for integrations or quick sharing.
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
          <div className="space-y-2 rounded-xl border border-slate-700/50 bg-slate-950/75 p-4 font-mono text-xs text-slate-100">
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
              Saved as <span className="font-semibold">{generatedApiKey.name}</span>. Store it
              now—we only show it once.
            </p>
          </div>
        ) : (
          <p className="text-[11px] text-slate-400">
            Keys include a timestamp so you can rotate or revoke them later.
          </p>
        )}
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
          <AlertTriangle className="h-4 w-4 flex-shrink-0 text-amber-400" />
          <p className="text-xs text-amber-200/90">
            <span className="font-semibold">Warning:</span> This is a 3rd party chat. Avoid entering
            sensitive information unless you know the creator.
          </p>
        </div>
      </section>
    </div>
  );

  return <div className="space-y-6 text-slate-200">{publicContent}</div>;
}
