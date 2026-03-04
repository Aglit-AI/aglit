import { useTypedTranslation } from '@/i18n';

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
    <section className="rounded-lg border border-slate-700/70 bg-slate-900/45 p-3">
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
          className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? t('setupWizard.steps.desktopPermissions.actions.working') : requestLabel}
        </button>
      </div>
    </section>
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
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div>
        <p className="text-lg font-semibold text-slate-100">
          {t('setupWizard.steps.desktopPermissions.title')}
        </p>
        <p className="mt-1 text-slate-300">{t('setupWizard.steps.desktopPermissions.subtitle')}</p>
      </div>

      <div
        className={`rounded-lg border px-3 py-2 text-xs ${
          complete
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
        }`}
      >
        {complete && requiredPermissions.length > 0
          ? t('setupWizard.steps.desktopPermissions.completion.ready')
          : `${t('setupWizard.steps.desktopPermissions.completion.incomplete')} (${grantedCount}/${permissions.length} granted)`}
      </div>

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

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onRefreshStatus}
          className="inline-flex items-center justify-center rounded-full border border-emerald-500/50 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-100 transition hover:border-emerald-400/70 hover:bg-emerald-500/25"
        >
          {t('setupWizard.steps.desktopPermissions.actions.recheckPermissions')}
        </button>
        <p className="text-[11px] text-slate-400">
          {t('setupWizard.steps.desktopPermissions.recheckHint')}
        </p>
      </div>

      {statusMessage ? <p className="text-xs text-amber-200">{statusMessage}</p> : null}
    </div>
  );
}
