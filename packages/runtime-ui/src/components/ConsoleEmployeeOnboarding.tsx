import { useState } from 'react';
import { HOME_ORIGIN } from '../../../web-app/src/config';
import { useTeamInvitations } from '../hooks/useTeamInvitations';
import { ApprovalOversightDialog } from './ApprovalOversightDialog';
import { Dialog } from './Dialog';

const actionClassName = 'inline-flex min-h-10 items-center justify-center rounded-lg border border-[var(--aglit-color-border)] px-4 py-2 text-sm font-medium hover:bg-[var(--aglit-color-raised)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2';

export function ConsoleEmployeeOnboarding({ onEmployeesChanged }: { onEmployeesChanged: () => Promise<void> }) {
  const invitationState = useTeamInvitations(() => { void onEmployeesChanged(); });
  const [dismissedDialog, setDismissedDialog] = useState<'notifications' | 'setup' | null>(null);
  const dialog = invitationState.invitations.length > 0 ? 'notifications'
    : invitationState.resolved && !invitationState.loading ? 'setup' : null;
  const isOpen = dialog !== null && dialog !== dismissedDialog;

  return (
    <main className="safe-area-container flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--aglit-color-canvas)] p-4 text-center text-[var(--aglit-color-text)]">
      {dialog ? (
        <button type="button" className={actionClassName} onClick={() => setDismissedDialog(null)}>
          {dialog === 'notifications' ? 'Open Notifications' : 'View setup instructions'}
        </button>
      ) : invitationState.error && !invitationState.loading ? (
        <>
          <p role="status">{invitationState.error}</p>
          <button type="button" className={actionClassName} onClick={() => void invitationState.refresh()}>
            Try again
          </button>
        </>
      ) : <p role="status">Checking for team invitations…</p>}

      {dialog === 'notifications' ? (
        <ApprovalOversightDialog
          isOpen={isOpen}
          onClose={() => setDismissedDialog('notifications')}
          items={[]}
          teamInvitations={invitationState}
          onDecision={async () => { throw new Error('No employee approval request is available.'); }}
          onResolved={() => undefined}
        />
      ) : dialog === 'setup' ? (
        <Dialog
          isOpen={isOpen}
          onClose={() => setDismissedDialog('setup')}
          title="No AI employees yet"
          description="Visit the homepage to set up your first AI employee."
          showHeaderIcon={false}
          sheetOnCompact
        >
          <a href={`${HOME_ORIGIN}/`} className={actionClassName}>Go to homepage</a>
        </Dialog>
      ) : null}
    </main>
  );
}
