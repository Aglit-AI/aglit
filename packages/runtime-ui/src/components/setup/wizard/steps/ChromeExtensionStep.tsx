import { useTypedTranslation } from '@/i18n';

import {
  SetupStepBanner,
  SetupStepCard,
  SetupStepLayout,
  setupInlineLinkClass,
  setupPrimaryButtonClass,
  setupSecondaryButtonClass,
  setupSuccessButtonClass,
} from '../SetupStepPrimitives';

type ChromeExtensionStepProps = {
  isWindows: boolean;
  isReady: boolean;
  statusNote: string | null;
  onOpenWebStore: () => void;
  onCopyWebStore: () => void;
  onOpenDetails: () => void;
  onCopyDetails: () => void;
  onRefreshStatus: () => void;
  onEnableFallback: () => void;
};

export function ChromeExtensionStep({
  isWindows,
  isReady,
  statusNote,
  onOpenWebStore,
  onCopyWebStore,
  onOpenDetails,
  onCopyDetails,
  onRefreshStatus,
  onEnableFallback,
}: ChromeExtensionStepProps) {
  const { t } = useTypedTranslation();

  return (
    <SetupStepLayout
      title={t('setupWizard.steps.chromeExtension.title')}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{t('setupWizard.steps.chromeExtension.subtitle')}</span>
          <button type="button" onClick={onEnableFallback} className={setupInlineLinkClass}>
            {t('setupWizard.steps.chromeExtension.enableFallback')}
          </button>
        </span>
      }
      summary={
        <SetupStepBanner tone={isReady ? 'success' : 'warning'}>
          {isReady
            ? t('setupWizard.steps.chromeExtension.status.ready')
            : statusNote || t('setupWizard.steps.chromeExtension.status.incomplete')}
        </SetupStepBanner>
      }
    >
      <SetupStepCard
        title={t('setupWizard.steps.chromeExtension.download.title')}
        description={t('setupWizard.steps.chromeExtension.download.description')}
        actions={
          <>
            <button type="button" onClick={onOpenWebStore} className={setupPrimaryButtonClass}>
              {t('setupWizard.steps.chromeExtension.actions.open')}
            </button>
            <button type="button" onClick={onCopyWebStore} className={setupSecondaryButtonClass}>
              {t('setupWizard.steps.chromeExtension.actions.copyLink')}
            </button>
          </>
        }
      ></SetupStepCard>

      <SetupStepCard
        title={t('setupWizard.steps.chromeExtension.userScripts.title')}
        description={`${t('setupWizard.steps.chromeExtension.userScripts.descriptionPrefix')} ${t('setupWizard.steps.chromeExtension.userScripts.allowUserScripts')}.`}
        actions={
          <>
            {!isWindows ? (
              <button type="button" onClick={onOpenDetails} className={setupPrimaryButtonClass}>
                {t('setupWizard.steps.chromeExtension.actions.open')}
              </button>
            ) : null}
            <button type="button" onClick={onCopyDetails} className={setupSecondaryButtonClass}>
              {t('setupWizard.steps.chromeExtension.actions.copyLink')}
            </button>
            <button type="button" onClick={onRefreshStatus} className={setupSuccessButtonClass}>
              {t('setupWizard.steps.chromeExtension.actions.verifySetup')}
            </button>
          </>
        }
      >
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-slate-200 underline underline-offset-2">
            {t('setupWizard.steps.chromeExtension.actions.showScreenshot')}
          </summary>
          <div className="mt-2 overflow-auto rounded-xl border border-slate-700/70">
            <img
              src="/chrome-extension-user-scripts.png"
              alt={t('setupWizard.steps.chromeExtension.imageAlt')}
              className="max-h-[240px] w-full object-contain bg-slate-900"
            />
          </div>
        </details>
      </SetupStepCard>
    </SetupStepLayout>
  );
}
