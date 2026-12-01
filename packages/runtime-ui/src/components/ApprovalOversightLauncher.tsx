import { useEffect, useState } from 'react';

import { Bell } from 'lucide-react';

import { runtimeAPI } from '../api/runtime-api';
import { useDocumentVisibility } from '../hooks/useDocumentVisibility';
import { useNotificationActionCount, type NotificationDevice } from '../hooks/useNotificationActionCount';
import { useTeamInvitations } from '../hooks/useTeamInvitations';
import { CountBadge } from './CountBadge';
import { NotificationAttentionDialog, useNotificationAttention } from './ApprovalOversightDialog';
import { sendApprovalDecision } from './approvals/approvalDecisions';

export function ApprovalOversightLauncher({
  devices,
}: {
  devices: readonly NotificationDevice[];
}) {
  const [open, setOpen] = useState(false);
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
  const { items, todoChats, reviewChats, pendingCount, loading, incomplete, hasDevices, refresh, scope } =
    useNotificationActionCount(devices, { live: open || visible });
  const teamInvitations = useTeamInvitations();
  const attentionState = useNotificationAttention({ items, todoChats, reviewChats, teamInvitations, isOpen: open });
  // Computers still loading their cards contribute their early counts.
  const actionCount = (attentionState.actionCount ?? 0) + pendingCount;
  useEffect(() => setOpen(false), [scope]);
  return (
    <>
      <button
        type="button"
        className="aglit-remote-header-icon-button relative shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
        aria-label={actionCount ? `Notifications, ${actionCount} actions need attention` : 'Notifications'}
        title={actionCount ? `Notifications: ${actionCount} actions need attention` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (document.activeElement instanceof HTMLElement &&
              document.activeElement.matches('textarea, input, [contenteditable="true"]')) {
            document.activeElement.blur();
          }
          setOpen(true);
          void refresh({ cancelRefetch: false });
          void teamInvitations.refresh();
        }}
      >
        <span className="relative inline-flex" aria-hidden="true">
          <Bell size={16} />
          <CountBadge count={actionCount ?? 0} className="aglit-notification-count-badge" />
        </span>
      </button>
      {(open || mounted) && <NotificationAttentionDialog
        key={scope}
        isOpen={open}
        onClose={() => setOpen(false)}
        attentionState={attentionState}
        loading={loading}
        teamInvitations={teamInvitations}
        notice={
          !hasDevices
            ? 'No connected computers are available to review requests.'
            : loading && !items.length && !todoChats.length ? 'Loading requests…'
              : incomplete ? 'Some computers could not be checked.' : ''
        }
        onDecision={(row, action, reason) => sendApprovalDecision(row, action,
          () => runtimeAPI.decideApprovalOversight(row, action, reason))}
        onResolved={() => void refresh()}
        onTodoChatChanged={() => void refresh()}
      />}
    </>
  );
}
