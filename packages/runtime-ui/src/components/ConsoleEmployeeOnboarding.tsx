import { useState } from 'react';
import { HOME_ORIGIN } from '../../../web-app/src/config';
import { useTeamInvitations } from '../hooks/useTeamInvitations';
import { ApprovalOversightDialog } from './ApprovalOversightDialog';

const actionClassName = 'inline-flex min-h-10 items-center justify-center rounded-lg border border-[var(--aglit-color-border)] px-4 py-2 text-sm font-medium hover:bg-[var(--aglit-color-raised)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2';

export function ConsoleEmployeeOnboarding({ onEmployeesChanged }: { onEmployeesChanged: () => Promise<void> }) {
  const invitationState = useTeamInvitations(() => { void onEmployeesChanged(); });
  const [notificationsDismissed, setNotificationsDismissed] = useState(false);
  const hasInvitations = invitationState.invitations.length > 0;

  return (
    <main className="safe-area-container flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--aglit-color-canvas)] p-4 text-center text-[var(--aglit-color-text)]">
      {hasInvitations ? (
        <button type="button" className={actionClassName} onClick={() => setNotificationsDismissed(false)}>
          Open Notifications
        </button>
      ) : invitationState.resolved ? (
        <>
          <h1 className="text-lg font-semibold">No AI employees</h1>
          <a href={`${HOME_ORIGIN}/`} className={actionClassName}>Set up Aglit</a>
        </>
      ) : invitationState.error && !invitationState.loading ? (
        <>
          <p role="status">{invitationState.error}</p>
          <button type="button" className={actionClassName} onClick={() => void invitationState.refresh()}>
            Try again
          </button>
        </>
      ) : <p role="status">Checking for team invitations…</p>}

      {hasInvitations ? (
        <ApprovalOversightDialog
          isOpen={!notificationsDismissed}
          onClose={() => setNotificationsDismissed(true)}
          items={[]}
          teamInvitations={invitationState}
          onDecision={async () => { throw new Error('No employee approval request is available.'); }}
          onResolved={() => undefined}
        />
      ) : null}
    </main>
  );
}
