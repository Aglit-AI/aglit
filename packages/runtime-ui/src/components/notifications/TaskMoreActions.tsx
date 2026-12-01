import { useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { NotificationActions } from './NotificationActions';
import { ActionResultLine, failedOutcome, type ActionOutcome } from './ActionResultLine';
import { useCancelTaskChat, useUpdateTask } from '../../hooks/useTasks';
import { humanReviewCompletion, taskCancellationReasons, type TaskCancellationResolution } from '../tasks/taskStatus';
import { TaskReassignForm } from '../tasks/TaskReassignForm';
import { TaskActionPopup } from '../OversightStuckEmployee';

/** A text link, like Details beside it, so the card's own decision stays the only prominent control. */
const linkClass = 'inline-flex min-h-9 items-center gap-1 whitespace-nowrap text-xs font-medium ' +
  'text-[var(--aglit-color-secondary)] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 ' +
  'disabled:cursor-not-allowed disabled:opacity-50';
const noTask = 'This chat has no task to complete or cancel.';
const itemClass = 'flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-medium ' +
  'hover:bg-current/10 focus-visible:outline focus-visible:outline-2 disabled:opacity-50';

/**
 * "More Actions" for the task behind a card that asks for something else (an approval):
 * Mark Complete, Cancel Task and Reassign, two clicks away and out of the way. Stopped and
 * question cards use it too. The three actions are always listed; a plain chat with no task
 * shows Mark Complete and Cancel Task as unavailable.
 */
export function TaskMoreActions({ row, disabled = false, onResolved, onDetails }: {
  row: { deviceId: string; employeeId: string; sessionId: string; taskId?: string; ticketId?: string };
  disabled?: boolean;
  onResolved: () => void;
  /** Opens the request's full details and audit; listed last, since the card already shows the request. */
  onDetails?: () => void;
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
    if (taskId) await cancelTaskChat.mutateAsync({ taskId, ...scope, resolution, authenticate: false });
  });
  const complete = () => void run('complete', 'Completing', 'Completion failed', async () => {
    if (taskId) await updateTask.mutateAsync({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion });
  });
  const locked = disabled || Boolean(busy && busy !== 'reassign');

  return <>
    <TaskActionPopup label="More Actions" disabled={locked} wide buttonClassName={linkClass}>
      {close => <>
        {/* Always the same three. A plain chat has no task to complete or cancel, so those
            two are shown unavailable with the reason; it can still be handed over. */}
        <button type="button" className={itemClass} disabled={!taskId || Boolean(busy)} title={taskId ? undefined : noTask}
          onClick={() => { close(); complete(); }}>
          <Check size={14} className="shrink-0" aria-hidden="true" />Mark Complete</button>
        {taskCancellationReasons.map(({ resolution, label: reason }) => (
          <button key={resolution} type="button" className={itemClass} disabled={!taskId || Boolean(busy)} title={taskId ? undefined : noTask}
            onClick={() => { close(); cancel(resolution); }}>Cancel Task: {reason}</button>
        ))}
        {!taskId && <p className="px-3 text-[11px] text-[var(--aglit-color-secondary)]">{noTask}</p>}
        <p className="px-3 pt-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--aglit-color-secondary)]">Reassign</p>
        <TaskReassignForm scope={scope} taskId={taskId} disabled={disabled || Boolean(busy && busy !== 'reassign')}
          onBusyChange={value => { inFlight.current = value; setBusy(value ? 'reassign' : null); }}
          onCompleted={() => { close(); onResolved(); }} ticket={ticket} onOutcome={setOutcome} />
        {onDetails && <button type="button" className={itemClass} onClick={() => { close(); onDetails(); }}>Request details and audit</button>}
      </>}
    </TaskActionPopup>
    <NotificationActions><ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} /></NotificationActions>
  </>;
}
