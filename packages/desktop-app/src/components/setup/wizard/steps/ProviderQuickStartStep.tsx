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

type ProviderQuickStartStepProps = {
  provider: Provider;
  requiresAuth: boolean;
  isReady: boolean;
  isLaunching: boolean;
  errorMessage: string | null;
  deviceCode: string | null;
  verificationUrl: string | null;
  onRetryStart: () => void;
};

export function ProviderQuickStartStep({
  provider,
  requiresAuth,
  isReady,
  isLaunching,
  errorMessage,
  deviceCode,
  verificationUrl,
  onRetryStart,
}: ProviderQuickStartStepProps) {
  const { t } = useTypedTranslation();
  const providerLabel = providerDisplayLabel(provider);

  return (
    <SetupStepCard className="border-cyan-500/20 bg-cyan-500/[0.04]">
      <SetupStepLayout
        title={t('setupWizard.steps.providerQuickStart.connectTitle', { provider: providerLabel })}
        headerAction={
          requiresAuth ? (
            <button
              type="button"
              onClick={onRetryStart}
              disabled={isLaunching}
              className={setupInlineLinkClass}
            >
              {isLaunching
                ? t('setupWizard.steps.providerQuickStart.actions.launching')
                : t('setupWizard.steps.providerQuickStart.actions.retryLaunch')}
            </button>
          ) : undefined
        }
        summary={
          <SetupStepBanner tone={isReady ? 'success' : 'warning'}>
            {isReady
              ? t('setupWizard.steps.providerQuickStart.status.ready', { provider: providerLabel })
              : requiresAuth
                ? t('setupWizard.steps.providerQuickStart.status.incompleteAuth', {
                    provider: providerLabel,
                  })
                : t('setupWizard.steps.providerQuickStart.status.incompleteNoAuth', {
                    provider: providerLabel,
                  })}
          </SetupStepBanner>
        }
      >
        <p className="text-slate-300">
          {requiresAuth
            ? t('setupWizard.steps.providerQuickStart.description.requiresAuth', {
                provider: providerLabel,
              })
            : t('setupWizard.steps.providerQuickStart.description.noAuthRequired', {
                provider: providerLabel,
              })}{' '}
          {t('setupWizard.steps.providerQuickStart.description.settingsHint')}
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
