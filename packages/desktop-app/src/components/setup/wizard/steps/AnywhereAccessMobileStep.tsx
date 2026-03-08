import { useTypedTranslation } from '@/i18n';

import {
  SetupStepBanner,
  SetupStepCard,
  SetupStepLayout,
  setupPrimaryButtonClass,
} from '../SetupStepPrimitives';

type AnywhereAccessMobileStepProps = {
  acknowledged: boolean;
  onOpenIos: () => void;
  onOpenAndroid: () => void;
  advanceLabel?: string;
};

export function AnywhereAccessMobileStep({
  acknowledged,
  onOpenIos,
  onOpenAndroid,
  advanceLabel = 'Continue',
}: AnywhereAccessMobileStepProps) {
  const { t } = useTypedTranslation();

  return (
    <SetupStepLayout
      title={t('setupWizard.steps.anywhereAccessMobile.title')}
      subtitle={t('setupWizard.steps.anywhereAccessMobile.subtitle', { advanceLabel })}
      summary={
        acknowledged ? (
          <SetupStepBanner tone="success">
            {t('setupWizard.steps.anywhereAccessMobile.markedComplete')}
          </SetupStepBanner>
        ) : undefined
      }
      footer={
        <>
          <button type="button" onClick={onOpenIos} className={setupPrimaryButtonClass}>
            {t('setupWizard.steps.anywhereAccessMobile.actions.openIos')}
          </button>
          <button type="button" onClick={onOpenAndroid} className={setupPrimaryButtonClass}>
            {t('setupWizard.steps.anywhereAccessMobile.actions.openAndroid')}
          </button>
        </>
      }
    >
      <SetupStepCard
        title={t('setupWizard.steps.anywhereAccessMobile.title')}
        description={t('setupWizard.steps.anywhereAccessMobile.subtitle', { advanceLabel })}
      >
        <p className="text-xs text-slate-300">
          Install the mobile app now, or skip it and come back later from system settings.
        </p>
      </SetupStepCard>
    </SetupStepLayout>
  );
}
