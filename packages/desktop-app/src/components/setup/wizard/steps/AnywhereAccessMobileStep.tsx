import { useTypedTranslation } from '@/i18n';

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
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div>
        <p className="text-lg font-semibold text-slate-100">
          {t('setupWizard.steps.anywhereAccessMobile.title')}
        </p>
        <p className="mt-1 text-slate-300">
          {t('setupWizard.steps.anywhereAccessMobile.subtitle', { advanceLabel })}
        </p>
      </div>

      {acknowledged ? (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100">
          {t('setupWizard.steps.anywhereAccessMobile.markedComplete')}
        </div>
      ) : null}

      <div className="mt-auto flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onOpenIos}
          className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35"
        >
          {t('setupWizard.steps.anywhereAccessMobile.actions.openIos')}
        </button>
        <button
          type="button"
          onClick={onOpenAndroid}
          className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/20 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/30"
        >
          {t('setupWizard.steps.anywhereAccessMobile.actions.openAndroid')}
        </button>
      </div>
    </div>
  );
}
