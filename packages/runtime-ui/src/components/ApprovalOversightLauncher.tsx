import { useEffect, useState } from 'react';

import { Bell } from 'lucide-react';

import { runtimeAPI } from '../api/runtime-api';
import { useNotificationActionCount } from '../hooks/useNotificationActionCount';
import { useTeamInvitations } from '../hooks/useTeamInvitations';
import { CountBadge } from './CountBadge';
import { ApprovalOversightDialog } from './ApprovalOversightDialog';

export function ApprovalOversightLauncher({
  employeeId,
  deviceId,
}: {
  employeeId?: string | null;
  deviceId?: string | null;
}) {
  const { count, items, incomplete, loading, refresh } =
    useNotificationActionCount(deviceId, employeeId);
  const teamInvitations = useTeamInvitations();
  const actionCount = (count ?? 0) + teamInvitations.invitations.length;
  const [open, setOpen] = useState(false);
  const scope = JSON.stringify([deviceId, employeeId]);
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
          void refresh();
          void teamInvitations.refresh();
        }}
      >
        <Bell size={16} aria-hidden="true" />
        <CountBadge count={actionCount ?? 0} className="aglit-notification-count-badge absolute -right-1 -top-1" />
      </button>
      {open && <ApprovalOversightDialog
        key={scope}
        isOpen
        onClose={() => setOpen(false)}
        items={items}
        teamInvitations={teamInvitations}
        notice={
          !deviceId
            ? 'Select a connected computer to review requests.'
            : incomplete ? 'Some requests could not be loaded. Refresh to try again.'
              : loading && !items.length ? 'Loading requests…' : ''
        }
        loadingChats={loading}
        onDecision={(row, action, reason) => runtimeAPI.decideApprovalOversight(row, action, reason)}
        onResolved={() => void refresh()}
        onRefresh={() => { void refresh(); void teamInvitations.refresh(); }}
      />}
    </>
  );
}
