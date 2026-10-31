import { useTypedTranslation } from '@/i18n';

import {
  SetupStepBanner,
  SetupStepCard,
  SetupStepLayout,
  setupPrimaryButtonClass,
  setupSecondaryButtonClass,
} from '../SetupStepPrimitives';

type EnterpriseExtensionMaintenanceStepProps = {
  isWindows: boolean;
  isDownloading: boolean;
  statusNote: string | null;
  onDownloadExtension: () => void;
  onOpenExtensionsPage: () => void;
  onCopyExtensionsUrl: () => void;
  onOpenDetails: () => void;
  onCopyDetails: () => void;
  onRefreshStatus: () => void;
};

export function EnterpriseExtensionMaintenanceStep({
  isWindows,
  isDownloading,
  statusNote,
  onDownloadExtension,
  onOpenExtensionsPage,
  onCopyExtensionsUrl,
  onOpenDetails,
  onCopyDetails,
  onRefreshStatus,
}: EnterpriseExtensionMaintenanceStepProps) {
  const { t } = useTypedTranslation();

  return (
    <SetupStepLayout
      title={t('setupWizard.steps.enterpriseExtensionMaintenance.title')}
      subtitle={t('setupWizard.steps.enterpriseExtensionMaintenance.subtitle')}
      summary={statusNote ? <SetupStepBanner tone="info">{statusNote}</SetupStepBanner> : undefined}
      footer={
        <>
          <button type="button" onClick={onOpenDetails} className={setupSecondaryButtonClass}>
            {t('setupWizard.steps.enterpriseExtensionMaintenance.actions.openDetails')}
          </button>
          <button type="button" onClick={onCopyDetails} className={setupSecondaryButtonClass}>
            {t('setupWizard.steps.enterpriseExtensionMaintenance.actions.copyDetails')}
          </button>
          <button type="button" onClick={onRefreshStatus} className={setupSecondaryButtonClass}>
            {t('setupWizard.steps.enterpriseExtensionMaintenance.actions.refreshStatus')}
          </button>
        </>
      }
    >
      <SetupStepCard>
        <ul className="list-disc space-y-1 pl-5 text-xs text-slate-300">
          <li>{t('setupWizard.steps.enterpriseExtensionMaintenance.bullets.unpackedSetup')}</li>
          <li>{t('setupWizard.steps.enterpriseExtensionMaintenance.bullets.reconnectOffline')}</li>
          <li>{t('setupWizard.steps.enterpriseExtensionMaintenance.bullets.reloadUpdates')}</li>
        </ul>
      </SetupStepCard>

      <SetupStepCard
        title={t('setupWizard.steps.enterpriseExtensionMaintenance.actions.downloadBundle')}
      >
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onDownloadExtension}
            disabled={isDownloading}
            className={setupPrimaryButtonClass}
          >
            {isDownloading
              ? t('setupWizard.steps.enterpriseExtensionMaintenance.actions.downloading')
              : t('setupWizard.steps.enterpriseExtensionMaintenance.actions.downloadBundle')}
          </button>
          {!isWindows ? (
            <button
              type="button"
              onClick={onOpenExtensionsPage}
              className={setupSecondaryButtonClass}
            >
              {t('setupWizard.steps.enterpriseExtensionMaintenance.actions.openExtensions')}
            </button>
          ) : null}
          <button type="button" onClick={onCopyExtensionsUrl} className={setupSecondaryButtonClass}>
            {t('setupWizard.steps.enterpriseExtensionMaintenance.actions.copyExtensions')}
          </button>
        </div>
      </SetupStepCard>
    </SetupStepLayout>
  );
}
