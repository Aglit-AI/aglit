import { useTypedTranslation } from '@/i18n';

import {
  SetupStepBanner,
  SetupStepCard,
  SetupStepLayout,
  setupPrimaryButtonClass,
  setupSecondaryButtonClass,
} from '../SetupStepPrimitives';

type ChromeJsFallbackStepProps = {
  chromeInstalled: boolean;
  jsAccessEnabled: boolean;
  isPolling: boolean;
  onOpenSetup: () => void;
  onRefreshStatus: () => void;
};

export function ChromeJsFallbackStep({
  chromeInstalled,
  jsAccessEnabled,
  isPolling,
  onOpenSetup,
  onRefreshStatus,
}: ChromeJsFallbackStepProps) {
  const { t } = useTypedTranslation();

  return (
    <SetupStepLayout
      title={t('setupWizard.steps.chromeJsFallback.title')}
      subtitle={t('setupWizard.steps.chromeJsFallback.subtitle')}
      summary={
        <SetupStepBanner tone={jsAccessEnabled ? 'success' : 'warning'}>
          {!chromeInstalled
            ? t('setupWizard.steps.chromeJsFallback.status.chromeNotDetected')
            : jsAccessEnabled
              ? t('setupWizard.steps.chromeJsFallback.status.enabled')
              : t('setupWizard.steps.chromeJsFallback.status.disabled')}
        </SetupStepBanner>
      }
      footer={
        <>
          <button
            type="button"
            onClick={onOpenSetup}
            disabled={isPolling || !chromeInstalled}
            className={setupPrimaryButtonClass}
          >
            {isPolling
              ? t('setupWizard.steps.chromeJsFallback.waitingForToggle')
              : t('setupWizard.steps.chromeJsFallback.openSetup')}
          </button>
          <button type="button" onClick={onRefreshStatus} className={setupSecondaryButtonClass}>
            {t('setupWizard.steps.chromeJsFallback.refreshStatus')}
          </button>
        </>
      }
    >
      <SetupStepCard>
        <ol className="list-decimal space-y-1 pl-5 text-xs text-slate-300">
          <li>{t('setupWizard.steps.chromeJsFallback.instructions.step1')}</li>
          <li>{t('setupWizard.steps.chromeJsFallback.instructions.step2')}</li>
          <li>{t('setupWizard.steps.chromeJsFallback.instructions.step3')}</li>
          <li>{t('setupWizard.steps.chromeJsFallback.instructions.step4')}</li>
        </ol>
      </SetupStepCard>

      <div className="overflow-hidden rounded-2xl border border-slate-700/70 bg-slate-900/65">
        <img
          src="/chrome-js-apple-events.png"
          alt={t('setupWizard.steps.chromeJsFallback.imageAlt')}
          className="max-h-[180px] w-full object-contain"
        />
      </div>
    </SetupStepLayout>
  );
}
