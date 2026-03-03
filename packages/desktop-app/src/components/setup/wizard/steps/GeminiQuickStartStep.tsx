import { useTypedTranslation } from '@/i18n';

import type { Provider } from '@aglit-ai/types';
import { providerDisplayLabel } from '@aglit-ai/types';

type GeminiQuickStartStepProps = {
  provider: Provider;
  requiresAuth: boolean;
  isReady: boolean;
  isLaunching: boolean;
  errorMessage: string | null;
  onRetryStart: () => void;
};

export function GeminiQuickStartStep({
  provider,
  requiresAuth,
  isReady,
  isLaunching,
  errorMessage,
  onRetryStart,
}: GeminiQuickStartStepProps) {
  const { t } = useTypedTranslation();
  const providerLabel = providerDisplayLabel(provider);

  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-lg font-semibold text-slate-100">
            {t('setupWizard.steps.geminiQuickStart.connectTitle', { provider: providerLabel })}
          </p>
        </div>
        {requiresAuth ? (
          <button
            type="button"
            onClick={onRetryStart}
            disabled={isLaunching}
            className="shrink-0 text-xs text-cyan-200 underline underline-offset-2 transition hover:text-cyan-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isLaunching
              ? t('setupWizard.steps.geminiQuickStart.actions.launching')
              : t('setupWizard.steps.geminiQuickStart.actions.retryLaunch')}
          </button>
        ) : null}
      </div>

      <div>
        <p className="mt-1 text-slate-300">
          {requiresAuth
            ? t('setupWizard.steps.geminiQuickStart.description.requiresAuth', {
                provider: providerLabel,
              })
            : t('setupWizard.steps.geminiQuickStart.description.noAuthRequired', {
                provider: providerLabel,
              })}{' '}
          {t('setupWizard.steps.geminiQuickStart.description.settingsHint')}
        </p>
      </div>

      <div
        className={`rounded-lg border px-3 py-2 text-xs ${
          isReady
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
        }`}
      >
        {isReady
          ? t('setupWizard.steps.geminiQuickStart.status.ready', { provider: providerLabel })
          : requiresAuth
            ? t('setupWizard.steps.geminiQuickStart.status.incompleteAuth', {
                provider: providerLabel,
              })
            : t('setupWizard.steps.geminiQuickStart.status.incompleteNoAuth', {
                provider: providerLabel,
              })}
      </div>

      {errorMessage ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          {errorMessage}
        </div>
      ) : null}
    </div>
  );
}
