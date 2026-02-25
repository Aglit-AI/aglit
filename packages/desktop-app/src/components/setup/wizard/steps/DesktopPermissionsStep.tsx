export type DesktopPermissionStatus =
  | 'not-determined'
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'unknown';

type DesktopPermissionsStepProps = {
  accessibilityStatus: DesktopPermissionStatus;
  screenRecordingStatus: DesktopPermissionStatus;
  accessibilityPending?: boolean;
  screenRecordingPending?: boolean;
  statusMessage?: string | null;
  onRequestAccessibility: () => void;
  onRequestScreenRecording: () => void;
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

function getStatusLabel(status: DesktopPermissionStatus): string {
  if (status === 'not-determined') return 'Not requested';
  if (status === 'restricted') return 'Restricted by macOS policy';
  return status.charAt(0).toUpperCase() + status.slice(1);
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
          {isGranted ? 'Granted' : getStatusLabel(status)}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onRequest}
          disabled={pending}
          className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? 'Working...' : requestLabel}
        </button>
      </div>
    </section>
  );
}

export function DesktopPermissionsStep({
  accessibilityStatus,
  screenRecordingStatus,
  accessibilityPending = false,
  screenRecordingPending = false,
  statusMessage = null,
  onRequestAccessibility,
  onRequestScreenRecording,
  onRefreshStatus,
}: DesktopPermissionsStepProps) {
  const complete = accessibilityStatus === 'granted' && screenRecordingStatus === 'granted';

  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div>
        <p className="text-lg font-semibold text-slate-100">Desktop permissions (macOS)</p>
        <p className="mt-1 text-slate-300">
          Grant these once so Aglit can automate desktop workflows reliably.
        </p>
      </div>

      <div
        className={`rounded-lg border px-3 py-2 text-xs ${
          complete
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
        }`}
      >
        {complete
          ? 'All required desktop permissions are granted.'
          : 'Setup is incomplete until Accessibility and Screen Recording are both granted.'}
      </div>

      <PermissionCard
        title="Accessibility"
        description="Needed to click, type, and inspect native app UI."
        detail='Open System Settings > Privacy & Security > Accessibility and enable "Aglit AI".'
        status={accessibilityStatus}
        pending={accessibilityPending}
        requestLabel="Open accessibility settings"
        onRequest={onRequestAccessibility}
      />

      <PermissionCard
        title="Screen Recording"
        description="Needed to read the screen for screenshots, context, and visual validation."
        detail='Grant "Aglit AI" in System Settings > Privacy & Security > Screen Recording.'
        status={screenRecordingStatus}
        pending={screenRecordingPending}
        requestLabel="Request screen recording"
        onRequest={onRequestScreenRecording}
      />

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onRefreshStatus}
          className="inline-flex items-center justify-center rounded-full border border-emerald-500/50 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-100 transition hover:border-emerald-400/70 hover:bg-emerald-500/25"
        >
          Re-check permissions
        </button>
        <p className="text-[11px] text-slate-400">
          If macOS just granted access, re-check here before continuing.
        </p>
      </div>

      {statusMessage ? <p className="text-xs text-amber-200">{statusMessage}</p> : null}
    </div>
  );
}
