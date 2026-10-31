import { useTypedTranslation } from '@/i18n';

import {
  SetupStepBanner,
  SetupStepCard,
  SetupStepLayout,
  setupPrimaryButtonClass,
  setupSuccessButtonClass,
} from '../SetupStepPrimitives';

export type DesktopPermissionStatus =
  | 'not-determined'
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'unknown';

export type DesktopPermissionCard = {
  key: string;
  title: string;
  description: string;
  detail: string;
  status: DesktopPermissionStatus;
  pending?: boolean;
  requestLabel: string;
  onRequest: () => void;
  required?: boolean;
};

type DesktopPermissionsStepProps = {
  permissions: DesktopPermissionCard[];
  statusMessage?: string | null;
  onRefreshStatus: () => void;
};

function getStatusBadgeClass(status: DesktopPermissionStatus): string {
  if (status === 'granted') {
    return 'border-emerald-500/50 bg-emerald-500/15 text-emerald-100';
  }
  if (status === 'denied' || status === 'restricted') {
    return 'border-amber-500/50 bg-amber-500/15 text-amber-100';
  }
  return 'border-slate-600/70 bg-slate-900/50 text-slate-200';
}

function getStatusLabel(
  status: DesktopPermissionStatus,
  t: ReturnType<typeof useTypedTranslation>['t']
): string {
  if (status === 'not-determined')
    return t('setupWizard.steps.desktopPermissions.status.notRequested');
  if (status === 'restricted')
    return t('setupWizard.steps.desktopPermissions.status.restrictedByPolicy');
  if (status === 'denied') return t('setupWizard.steps.desktopPermissions.status.denied');
  if (status === 'unknown') return t('setupWizard.steps.desktopPermissions.status.unknown');
  return t('setupWizard.steps.desktopPermissions.status.granted');
}

type PermissionCardProps = {
  title: string;
  description: string;
  detail: string;
  status: DesktopPermissionStatus;
  pending?: boolean;
  requestLabel: string;
  onRequest: () => void;
};

function PermissionCard({
  title,
  description,
  detail,
  status,
  pending = false,
  requestLabel,
  onRequest,
}: PermissionCardProps) {
  const { t } = useTypedTranslation();
  const isGranted = status === 'granted';

  return (
    <SetupStepCard>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-slate-100">{title}</p>
          <p className="mt-1 text-xs text-slate-300">{description}</p>
          <p className="mt-1 text-[11px] text-slate-400">{detail}</p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${getStatusBadgeClass(
            status
          )}`}
        >
          {isGranted
            ? t('setupWizard.steps.desktopPermissions.status.granted')
            : getStatusLabel(status, t)}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onRequest}
          disabled={pending}
          className={setupPrimaryButtonClass}
        >
          {pending ? t('setupWizard.steps.desktopPermissions.actions.working') : requestLabel}
        </button>
      </div>
    </SetupStepCard>
  );
}

export function DesktopPermissionsStep({
  permissions,
  statusMessage = null,
  onRefreshStatus,
}: DesktopPermissionsStepProps) {
  const { t } = useTypedTranslation();
  const requiredPermissions = permissions.filter(permission => permission.required);
  const complete = requiredPermissions.every(permission => permission.status === 'granted');
  const grantedCount = permissions.filter(permission => permission.status === 'granted').length;

  return (
    <SetupStepLayout
      title={t('setupWizard.steps.desktopPermissions.title')}
      subtitle={t('setupWizard.steps.desktopPermissions.subtitle')}
      summary={
        <SetupStepBanner tone={complete ? 'success' : 'warning'}>
          {complete && requiredPermissions.length > 0
            ? t('setupWizard.steps.desktopPermissions.completion.ready')
            : `${t('setupWizard.steps.desktopPermissions.completion.incomplete')} (${grantedCount}/${permissions.length} granted)`}
        </SetupStepBanner>
      }
      footer={
        <>
          <button type="button" onClick={onRefreshStatus} className={setupSuccessButtonClass}>
            {t('setupWizard.steps.desktopPermissions.actions.recheckPermissions')}
          </button>
          <p className="text-[11px] text-slate-400">
            {t('setupWizard.steps.desktopPermissions.recheckHint')}
          </p>
        </>
      }
    >
      {permissions.map(permission => (
        <PermissionCard
          key={permission.key}
          title={permission.title}
          description={permission.description}
          detail={permission.detail}
          status={permission.status}
          pending={permission.pending}
          requestLabel={permission.requestLabel}
          onRequest={permission.onRequest}
        />
      ))}

      {statusMessage ? <SetupStepBanner tone="warning">{statusMessage}</SetupStepBanner> : null}
    </SetupStepLayout>
  );
}
