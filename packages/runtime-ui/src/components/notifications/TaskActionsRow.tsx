import { useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { NotificationActions } from './NotificationActions';
import { ActionResultLine, failedOutcome, type ActionOutcome } from './ActionResultLine';
import { useCancelTaskChat, useUpdateTask } from '../../hooks/useTasks';
import { humanReviewCompletion, taskCancellationReasons, type TaskCancellationResolution } from '../tasks/taskStatus';
import { TaskReassignForm } from '../tasks/TaskReassignForm';
import { TaskActionPopup } from '../OversightStuckEmployee';

/** Text-only, so the card's own decision (Approve, Reject) stays the only prominent control. */
const quietActionClass = 'inline-flex min-h-11 min-w-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11px] font-medium ' +
  'text-[var(--aglit-color-secondary)] hover:bg-current/10 hover:text-[var(--aglit-color-text)] ' +
  'focus-visible:outline focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 sm:text-xs';

/**
 * Cancel Task, Reassign and Complete Task for the task behind a card, in the last row of
 * the card's action area: the same place on every card, one click each. Cards that already
 * ask for something else (an approval) show it quietly below their own buttons.
 */
export function TaskActionsRow({ row, disabled = false, onResolved }: {
  row: { deviceId: string; employeeId: string; sessionId: string; taskId?: string; ticketId?: string };
  disabled?: boolean;
  onResolved: () => void;
}) {
  const { deviceId, employeeId, sessionId, taskId } = row;
  const scope = { deviceId, employeeId, sessionId };
  const ticket = row.ticketId?.trim().toUpperCase() || undefined;
  const label = ticket ?? 'the task';
  const cancelTaskChat = useCancelTaskChat(deviceId ? { deviceId, employeeId } : undefined);
  const updateTask = useUpdateTask(deviceId ? { deviceId } : undefined);
  const [busy, setBusy] = useState<'cancel' | 'reassign' | 'complete' | null>(null);
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);
  const inFlight = useRef(false);
  if (!taskId) return null;

  const run = async (action: 'cancel' | 'complete', doing: string, failed: string, work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setOutcome({ action, result: 'pending', message: `${doing} ${label}…` });
    try { await work(); onResolved(); }
    catch (failure) { setOutcome(failedOutcome(action, failed, failure)); }
    finally { setBusy(null); inFlight.current = false; }
  };
  const cancel = (resolution: TaskCancellationResolution) => void run('cancel', 'Cancelling', 'Cancel failed', async () => {
    await cancelTaskChat.mutateAsync({ taskId, ...scope, resolution, authenticate: false });
  });
  const complete = () => void run('complete', 'Completing', 'Completion failed', async () => {
    await updateTask.mutateAsync({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion });
  });
  const locked = disabled || Boolean(busy);

  return <NotificationActions>
    <div data-swipe-ignore aria-label="Task actions" role="group" className="flex flex-nowrap items-center justify-end gap-1">
      <TaskActionPopup label={busy === 'cancel' ? 'Cancelling…' : 'Cancel Task'} disabled={locked} buttonClassName={quietActionClass}>
        {close => taskCancellationReasons.map(({ resolution, label: reason }) => (
          <button key={resolution} type="button"
            className="min-h-11 rounded-lg px-3 text-left text-xs font-medium hover:bg-current/10 focus-visible:outline focus-visible:outline-2"
            onClick={() => { close(); cancel(resolution); }}>{reason}</button>
        ))}
      </TaskActionPopup>
      <TaskActionPopup label="Reassign" disabled={disabled || Boolean(busy && busy !== 'reassign')} wide buttonClassName={quietActionClass}>
        {close => <TaskReassignForm scope={scope} taskId={taskId} disabled={disabled || Boolean(busy && busy !== 'reassign')}
          onBusyChange={value => { inFlight.current = value; setBusy(value ? 'reassign' : null); }}
          onCompleted={() => { close(); onResolved(); }} ticket={ticket} onOutcome={setOutcome} />}
      </TaskActionPopup>
      <button type="button" disabled={locked} className={quietActionClass} onClick={complete}>
        <Check size={14} className="shrink-0" aria-hidden="true" />{busy === 'complete' ? 'Completing…' : 'Complete Task'}</button>
    </div>
    <ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} />
  </NotificationActions>;
}
