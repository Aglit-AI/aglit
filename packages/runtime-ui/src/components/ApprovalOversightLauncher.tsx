import { useEffect, useRef, useState } from 'react';
import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';
import { useQuery } from '@tanstack/react-query';
import { fetchPipelinePreference, pipelinePreferenceKey } from '../config/notificationPreferences';
import { usePipelineNotices } from './notifications/DeploysTab';
import { deviceNotices } from './notifications/operationalNotices';
import { readFleet } from './tasks/FleetHealthDialog';

import { Bell } from 'lucide-react';

import { runtimeAPI } from '../api/runtime-api';
import { useDocumentVisibility } from '../hooks/useDocumentVisibility';
import { useNotificationActionCount, type NotificationDevice } from '../hooks/useNotificationActionCount';
import { useTeamInvitations } from '../edition';
import { CountBadge } from './CountBadge';
import { Dialog } from './Dialog';
import { useNotificationAttention } from './useNotificationAttention';
import { startOperationsTiming } from '../utils/operationsTiming';
import { sendApprovalDecision } from './approvals/approvalDecisions';
import { retryTransientModuleLoad } from '../config/stale-chunk-recovery';

type NotificationDialog = typeof import('./ApprovalOversightDialog').NotificationAttentionDialog;
const loadNotificationDialog = () => retryTransientModuleLoad(() => import('./ApprovalOversightDialog'));

export function ApprovalOversightLauncher({
  devices,
}: {
  devices: readonly NotificationDevice[];
}) {
  const [open, setOpen] = useState(false);
  const [notificationDialog, setNotificationDialog] = useState<NotificationDialog | null>(null);
  const [dialogFailed, setDialogFailed] = useState(false);
  useEffect(() => {
    if (!open || notificationDialog || dialogFailed) return;
    let cancelled = false;
    void loadNotificationDialog().then(module => {
      if (!cancelled) setNotificationDialog(() => module.NotificationAttentionDialog);
    }, () => {
      if (!cancelled) setDialogFailed(true);
    });
    return () => { cancelled = true; };
  }, [open, notificationDialog, dialogFailed]);
  const NotificationAttentionDialog = notificationDialog;
  const countTiming = useRef<ReturnType<typeof startOperationsTiming>>(undefined);
  const countWasReady = useRef(false);
  // Keep the dialog mounted briefly after closing so it can animate out.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (open) { setMounted(true); return; }
    const timer = window.setTimeout(() => setMounted(false), 220);
    return () => window.clearTimeout(timer);
  }, [open]);
  // Follow each computer live while this window is visible, not only while the dialog is
  // open: what another window or a teammate clears leaves the bell and the list at once.
  // A hidden tab lets go and catches up from the first frame when it is shown again.
  const visible = useDocumentVisibility();
  const { items, todoChats, reviewChats, pendingCount, loading, incomplete, privatePhone, phoneOnly, rosterNotice, failedChecks, hasDevices, hasConfirmedCount, lastContact, refresh, retryFailedChecks, scope } =
    useNotificationActionCount(devices, { live: true, paused: !visible, panelOpen: open });
  const needsAccess = (status?: number) => status === 401 || status === 403 || status === 428;
  const access = failedChecks.filter(check => needsAccess(check.status)).map(check => check.name);
  const incompatible = failedChecks.filter(check => check.status === 400 || check.status === 426).map(check => check.name);
  const unavailable = failedChecks.filter(check => check.unavailable && !needsAccess(check.status) &&
    check.status !== 400 && check.status !== 426).map(check => check.name);
  const partial = failedChecks.filter(check => !check.unavailable).map(check => check.name);
  // Release and fleet catalogs require the Console's remote account transport.
  // They must not turn a verified phone chat inventory into a failed check.
  const live = visible && !privatePhone;
  const pipelinePreference = useQuery({
    queryKey: [...pipelinePreferenceKey, scope],
    queryFn: fetchPipelinePreference,
    enabled: live,
  });
  const showPipelines = !privatePhone && pipelinePreference.data === true;
  const releases = usePipelineNotices(live && showPipelines);
  const pipelines = !showPipelines ? { notices: [], checking: false, incomplete: false, failedNames: [] } : releases;
  // A check in progress is not a notice: nobody can act on it.
  const pipelineNotice = !pipelines.incomplete || pipelines.checking ? ''
    : pipelines.failedNames.length ? `Couldn’t check release notifications on ${pipelines.failedNames.join(', ')}. Retrying automatically.`
      : 'Some release notifications couldn’t be checked. Retrying automatically.';
  const checkNotice = [
    rosterNotice,
    pipelineNotice,
    access.length ? `Check your access and device verification for ${access.join(', ')}.` : '',
    incompatible.length ? `Update the mobile app to retry notifications from ${incompatible.join(', ')}.` : '',
    unavailable.length ? `Couldn’t reach ${unavailable.join(', ')} to check notifications.` : '',
    partial.length ? `Couldn’t finish checking notifications on ${partial.join(', ')}.` : '',
  ].filter(Boolean).join(' ');
  const teamInvitations = useTeamInvitations();
  const health = useQuery({
    queryKey: ['notification-fleet', scope], enabled: live && hasDevices && teamInvitations.hasAccount,
    // The only use here is the offline notice, which needs five minutes offline anyway.
    staleTime: 60_000, refetchInterval: live ? 300_000 : false, retry: false,
    queryFn: ({ signal }) => readFleet(undefined, AbortSignal.any([signal, AbortSignal.timeout(60_000)])),
  });
  const snapshot = health.isError ? undefined : health.data?.snapshot;
  const operational = [...pipelines.notices, ...deviceNotices(snapshot?.devices ?? [],
    Date.parse(snapshot?.observed_at ?? ''), deviceId => buildRemoteBrowserRoutePath('deviceHome', { deviceId }),
    lastContact, performance.now())];
  const attentionState = useNotificationAttention({ items, todoChats, reviewChats, teamInvitations, isOpen: open, operational });
  // Computers still loading their cards contribute their early counts.
  // The bell shows what the panel lists, on every page. The Tasks board's
  // Needs attention column counts board tasks, not notifications for you.
  const actionCount = (attentionState.actionCount ?? 0) + pendingCount;
  // A single early failure says nothing about the computers still responding.
  // Keep release errors in the panel and accessible label, separate from chat counts.
  const checkingCount = !actionCount && loading && !hasConfirmedCount;
  const countUnavailable = !actionCount && !checkingCount && incomplete;
  const countLabel = actionCount ? `Notifications for you, ${actionCount} pending actions`
    : countUnavailable ? 'Notifications for you, count incomplete'
    : checkingCount ? 'Checking notifications for you' : 'Notifications for you';
  useEffect(() => setOpen(false), [scope]);
  const badgeLabel = checkNotice ? `${countLabel}. ${checkNotice}` : countLabel;
  useEffect(() => {
    if (!open) {
      countTiming.current?.cancel();
      countTiming.current = undefined;
    } else if ((hasConfirmedCount || !hasDevices) && teamInvitations.resolved && !pipelines.checking) {
      countTiming.current?.finish(incomplete || pipelines.incomplete ? 'unhealthy' : 'healthy', countWasReady.current ? 'cached' : 'fresh');
      countTiming.current = undefined;
    } else if (teamInvitations.error || (incomplete && !loading)) {
      countTiming.current?.finish('unhealthy', 'fresh');
      countTiming.current = undefined;
    }
  }, [open, hasConfirmedCount, hasDevices, incomplete, loading, teamInvitations.resolved, teamInvitations.error, pipelines.checking, pipelines.incomplete]);
  useEffect(() => () => countTiming.current?.cancel(), []);
  return (
    <>
      <button
        type="button"
        className="aglit-remote-header-icon-button relative shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
        aria-label={badgeLabel}
        aria-busy={checkingCount}
        title={badgeLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (document.activeElement instanceof HTMLElement &&
              document.activeElement.matches('textarea, input, [contenteditable="true"]')) {
            document.activeElement.blur();
          }
          countTiming.current?.cancel();
          countWasReady.current = (hasConfirmedCount || !hasDevices) && teamInvitations.resolved && !pipelines.checking && !pipelineNotice;
          countTiming.current = startOperationsTiming('notification_count', 30_000);
          setDialogFailed(false);
          setOpen(true);
          void refresh({ cancelRefetch: false });
          void teamInvitations.refresh();
        }}
      >
        <span className="relative inline-flex" aria-hidden="true">
          <Bell size={16} />
          {countUnavailable ? <span className="aglit-count-badge aglit-notification-count-badge">!</span> : (
            <CountBadge count={actionCount} className="aglit-notification-count-badge" />
          )}
        </span>
      </button>
      {open && !NotificationAttentionDialog && <Dialog
        isOpen onClose={() => setOpen(false)} title="Notifications" showHeaderIcon={false} maxWidth="xl" sheetOnCompact
      >
        {dialogFailed ? <button type="button" className="px-4 py-2 underline" onClick={() => setDialogFailed(false)}>
          Retry opening notifications
        </button> : <p role="status" className="p-4 text-sm text-[var(--aglit-color-secondary)]">Opening notifications…</p>}
      </Dialog>}
      {(open || mounted) && NotificationAttentionDialog && <NotificationAttentionDialog
        key={scope}
        isOpen={open}
        onClose={() => setOpen(false)}
        attentionState={attentionState}
        loading={loading}
        phoneOnly={phoneOnly}
        teamInvitations={teamInvitations}
        notice={!privatePhone && !teamInvitations.hasAccount
          ? 'Sign in to check team invitations and requests from your computers.'
          : !hasDevices ? 'No connected computers are available to review requests.' : checkNotice}
        onRetryChecks={(privatePhone || teamInvitations.hasAccount) && incomplete ? retryFailedChecks : undefined}
        onDecision={(row, action, reason) => sendApprovalDecision(row, action,
          () => runtimeAPI.decideApprovalOversight(row, action, reason))}
        onResolved={() => void refresh()}
        onTodoChatChanged={() => void refresh()}
      />}
    </>
  );
}
