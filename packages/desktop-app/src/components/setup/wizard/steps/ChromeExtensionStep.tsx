import { useTypedTranslation } from '@/i18n';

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
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-lg font-semibold text-slate-100">
            {t('setupWizard.steps.chromeExtension.title')}
          </p>
          <p className="mt-1 text-slate-300">{t('setupWizard.steps.chromeExtension.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={onEnableFallback}
          className="shrink-0 text-xs text-amber-200 underline underline-offset-2 transition hover:text-amber-100"
        >
          {t('setupWizard.steps.chromeExtension.enableFallback')}
        </button>
      </div>

      <div
        className={`rounded-lg border px-3 py-2 text-xs ${
          isReady
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
        }`}
      >
        {isReady
          ? t('setupWizard.steps.chromeExtension.status.ready')
          : statusNote || t('setupWizard.steps.chromeExtension.status.incomplete')}
      </div>

      <div className="space-y-3">
        <div>
          <p className="text-sm font-semibold text-slate-100">
            {t('setupWizard.steps.chromeExtension.download.title')}
          </p>
          <p className="mt-1 text-xs text-slate-300">
            {t('setupWizard.steps.chromeExtension.download.description')}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onOpenWebStore}
              className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35"
            >
              {t('setupWizard.steps.chromeExtension.actions.open')}
            </button>
            <button
              type="button"
              onClick={onCopyWebStore}
              className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80"
            >
              {t('setupWizard.steps.chromeExtension.actions.copyLink')}
            </button>
          </div>
        </div>

        <div>
          <p className="text-sm font-semibold text-slate-100">
            {t('setupWizard.steps.chromeExtension.userScripts.title')}
          </p>
          <p className="mt-1 text-xs text-slate-300">
            {t('setupWizard.steps.chromeExtension.userScripts.descriptionPrefix')}{' '}
            <span className="font-semibold">
              {t('setupWizard.steps.chromeExtension.userScripts.allowUserScripts')}
            </span>
            .
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {!isWindows ? (
              <button
                type="button"
                onClick={onOpenDetails}
                className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35"
              >
                {t('setupWizard.steps.chromeExtension.actions.open')}
              </button>
            ) : null}
            <button
              type="button"
              onClick={onCopyDetails}
              className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80"
            >
              {t('setupWizard.steps.chromeExtension.actions.copyLink')}
            </button>
            <button
              type="button"
              onClick={onRefreshStatus}
              className="inline-flex items-center justify-center rounded-full border border-emerald-500/50 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-100 transition hover:border-emerald-400/70 hover:bg-emerald-500/25"
            >
              {t('setupWizard.steps.chromeExtension.actions.verifySetup')}
            </button>
          </div>

          <details className="mt-2">
            <summary className="cursor-pointer text-xs font-medium text-slate-200 underline underline-offset-2">
              {t('setupWizard.steps.chromeExtension.actions.showScreenshot')}
            </summary>
            <div className="mt-2 overflow-auto rounded-md border border-slate-700/70">
              <img
                src="/chrome-extension-user-scripts.png"
                alt={t('setupWizard.steps.chromeExtension.imageAlt')}
                className="max-h-[240px] w-full object-contain bg-slate-900"
              />
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
