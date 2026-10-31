import { useTypedTranslation } from '@/i18n';

import { useEffect, useMemo, useState } from 'react';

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
  authMode: 'api_key' | 'email';
  allowedEmailPatterns: string[];
  updatingEmailPatterns?: boolean;
  onUpdateEmailPatterns: (patterns: string[]) => void;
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
  authMode,
  allowedEmailPatterns,
  updatingEmailPatterns = false,
  onUpdateEmailPatterns,
  onTogglePreference,
  isPreferenceDisabled,
  chatConfigError,
}: PublishConfiguratorDialogProps) {
  const { t } = useTypedTranslation();
  const [emailPatternsDraft, setEmailPatternsDraft] = useState('');
  useEffect(() => {
    setEmailPatternsDraft(allowedEmailPatterns.join('\n'));
  }, [allowedEmailPatterns]);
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
        title: t('agents.publishConfigurator.preferences.showToolActivity.title'),
        description: t('agents.publishConfigurator.preferences.showToolActivity.description'),
        icon: <EyeOff className="h-4 w-4" />,
      },
    ],
    [t]
  );

  const publicContent = (
    <div className="space-y-5">
      {subscriptionTier === 'free' ? (
        <section className="space-y-2 rounded-2xl border border-amber-400/30 bg-amber-500/10 p-5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-100">
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>{t('agents.publishConfigurator.freePlan.noticeTitle')}</span>
          </div>
          <p className="text-xs text-amber-100/90">
            {t('agents.publishConfigurator.freePlan.noticeDescription')}
          </p>
          <UpgradePlanDialog currentTier={subscriptionTier as any} size="sm" variant="primary">
            {t('agents.publishConfigurator.freePlan.upgradeAction')}
          </UpgradePlanDialog>
        </section>
      ) : null}

      <section className="space-y-4 rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5">
        <div>
          <p className="text-sm font-semibold text-white">
            {t('agents.publishConfigurator.visibility.title')}
          </p>
          <p className="mt-1 text-xs text-slate-300/80">
            {t('agents.publishConfigurator.visibility.description')}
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
                ariaLabel={t('agents.publishConfigurator.toggleAriaLabel', { title: block.title })}
              />
            </div>
          ))}
          <div className="flex h-full items-start justify-between gap-4 rounded-xl border border-slate-700/50 bg-slate-900/35 px-4 py-3">
            <div className="flex items-start gap-3">
              <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg border border-slate-600/40 text-slate-200">
                <Key className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-white">
                  {t('agents.publishConfigurator.requireApiKey.title')}
                </p>
                <p className="mt-1 text-xs text-slate-300/80">
                  {t('agents.publishConfigurator.requireApiKey.description')}
                </p>
              </div>
            </div>
            <ToggleButton
              value={requireApiKey}
              onChange={value => onTogglePreference('requireApiKey', value)}
              disabled={!isPublished || isPreferenceDisabled('requireApiKey')}
              ariaLabel={t('agents.publishConfigurator.requireApiKey.toggleAriaLabel')}
            />
          </div>
        </div>
        {!isPublished ? (
          <p className="text-xs text-slate-400">
            {t('agents.publishConfigurator.visibility.publishFirstHint')}
          </p>
        ) : null}
        {authMode === 'email' ? (
          <div className="rounded-xl border border-slate-700/50 bg-slate-900/35 px-4 py-3 space-y-2">
            <p className="text-xs font-semibold text-white">Allowed Emails / Patterns</p>
            <p className="text-[11px] text-slate-300/80">
              One per line. Use exact emails (`allen@aglit.ai`) or domain wildcards
              (`*@company.com`).
            </p>
            <textarea
              value={emailPatternsDraft}
              onChange={event => setEmailPatternsDraft(event.target.value)}
              rows={4}
              placeholder={'*@company.com\allen@aglit.ai'}
              className="w-full rounded-md border border-slate-700 bg-slate-950/70 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/50"
            />
            <button
              type="button"
              disabled={!isPublished || updatingEmailPatterns}
              onClick={() => {
                const patterns = emailPatternsDraft
                  .split(/\n|,/)
                  .map(value => value.trim())
                  .filter(Boolean);
                onUpdateEmailPatterns(patterns);
              }}
              className="inline-flex items-center gap-2 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {updatingEmailPatterns ? 'Saving...' : 'Save Email Rules'}
            </button>
          </div>
        ) : null}
        {chatConfigError ? <p className="text-xs text-amber-300/90">{chatConfigError}</p> : null}
      </section>

      <section className="space-y-3 rounded-2xl border border-slate-700/50 bg-slate-900/40 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-white">
              {t('agents.publishConfigurator.apiKey.title')}
            </p>
            <p className="text-xs text-slate-300/80">
              {t('agents.publishConfigurator.apiKey.description')}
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
                <span>{t('agents.publishConfigurator.apiKey.generating')}</span>
              </>
            ) : (
              <>
                <Key className="h-3.5 w-3.5" />
                <span>{t('agents.publishConfigurator.apiKey.generate')}</span>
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
                {copiedGeneratedKey
                  ? t('agents.publishConfigurator.apiKey.copied')
                  : t('common.action.copy')}
              </button>
            </div>
            <p className="text-[11px] text-slate-400">
              {t('agents.publishConfigurator.apiKey.savedAsHint', {
                name: generatedApiKey.name,
              })}
            </p>
          </div>
        ) : (
          <p className="text-[11px] text-slate-400">
            {t('agents.publishConfigurator.apiKey.keysIncludeTimestamp')}
          </p>
        )}
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
          <AlertTriangle className="h-4 w-4 flex-shrink-0 text-amber-400" />
          <p className="text-xs text-amber-200/90">
            <span className="font-semibold">{t('agents.publishConfigurator.warning.title')}</span>{' '}
            {t('agents.publishConfigurator.warning.description')}
          </p>
        </div>
      </section>
    </div>
  );

  return <div className="space-y-6 text-slate-200">{publicContent}</div>;
}
