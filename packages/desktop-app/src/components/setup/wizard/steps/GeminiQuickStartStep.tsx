import { ProviderDeviceCodePanel } from '@/components/setup/ProviderDeviceCodePanel';
import { useTypedTranslation } from '@/i18n';

import type { Provider } from '@aglit-ai/types';
import { providerDisplayLabel } from '@aglit-ai/types';

import {
  SetupStepBanner,
  SetupStepCard,
  SetupStepLayout,
  setupInlineLinkClass,
} from '../SetupStepPrimitives';

type GeminiQuickStartStepProps = {
  provider: Provider;
  requiresAuth: boolean;
  isReady: boolean;
  isLaunching: boolean;
  errorMessage: string | null;
  deviceCode: string | null;
  verificationUrl: string | null;
  onRetryStart: () => void;
};

export function GeminiQuickStartStep({
  provider,
  requiresAuth,
  isReady,
  isLaunching,
  errorMessage,
  deviceCode,
  verificationUrl,
  onRetryStart,
}: GeminiQuickStartStepProps) {
  const { t } = useTypedTranslation();
  const providerLabel = providerDisplayLabel(provider);

  return (
    <SetupStepCard className="border-cyan-500/20 bg-cyan-500/[0.04]">
      <SetupStepLayout
        title={t('setupWizard.steps.geminiQuickStart.connectTitle', { provider: providerLabel })}
        headerAction={
          requiresAuth ? (
            <button
              type="button"
              onClick={onRetryStart}
              disabled={isLaunching}
              className={setupInlineLinkClass}
            >
              {isLaunching
                ? t('setupWizard.steps.geminiQuickStart.actions.launching')
                : t('setupWizard.steps.geminiQuickStart.actions.retryLaunch')}
            </button>
          ) : undefined
        }
        summary={
          <SetupStepBanner tone={isReady ? 'success' : 'warning'}>
            {isReady
              ? t('setupWizard.steps.geminiQuickStart.status.ready', { provider: providerLabel })
              : requiresAuth
                ? t('setupWizard.steps.geminiQuickStart.status.incompleteAuth', {
                    provider: providerLabel,
                  })
                : t('setupWizard.steps.geminiQuickStart.status.incompleteNoAuth', {
                    provider: providerLabel,
                  })}
          </SetupStepBanner>
        }
      >
        <p className="text-slate-300">
          {requiresAuth
            ? t('setupWizard.steps.geminiQuickStart.description.requiresAuth', {
                provider: providerLabel,
              })
            : t('setupWizard.steps.geminiQuickStart.description.noAuthRequired', {
                provider: providerLabel,
              })}{' '}
          {t('setupWizard.steps.geminiQuickStart.description.settingsHint')}
        </p>

        {errorMessage ? <SetupStepBanner tone="warning">{errorMessage}</SetupStepBanner> : null}
        <ProviderDeviceCodePanel
          provider={provider}
          deviceCode={deviceCode}
          verificationUrl={verificationUrl}
        />
      </SetupStepLayout>
    </SetupStepCard>
  );
}
