import { useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { TASK_LIFECYCLE_ACTIONS } from '@aglit-ai/types';
import type { ReactNode } from 'react';
import { RuntimeAPI } from '../../api/runtime-api';
import { ActionResultLine, failedOutcome, type ActionOutcome } from './ActionResultLine';
import { useCancelTaskChat, useUpdateTask } from '../../hooks/useTasks';
import { humanReviewCompletion, taskCancellationReasons, type TaskCancellationResolution } from '../tasks/taskStatus';
import { TaskReassignForm } from '../tasks/TaskReassignForm';
import { sendTaskContinue } from '../tasks/TaskContinueButton';
import { glassButtonClass } from '../glass/LiquidGlass';

/** The compact button every card's task actions use. */
export const taskActionClass = `${glassButtonClass} min-h-11 min-w-0 whitespace-nowrap !px-2 !text-[11px] sm:!text-xs`;
/** A text link, so the card's own decision stays the only prominent control. */
const linkClass = 'inline-flex min-h-9 items-center gap-1 whitespace-nowrap text-xs font-medium ' +
  'text-[var(--aglit-color-secondary)] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 ' +
  'disabled:cursor-not-allowed disabled:opacity-50';
// Left-aligned: the row opens directly below the Task Actions link that reveals it.
const rowClass = 'flex flex-nowrap items-center justify-start gap-1 sm:gap-2';
const noTask = 'This chat has no task to complete or cancel.';

/**
 * "Task Actions" for the task behind a card that asks for something else (an approval or a
 * question, a stopped task, a review). The link sits at the bottom left and expands in place, under the card's own actions, into the same row a
 * stopped task shows: Cancel Task, Reassign, Mark Complete. Nothing floats over the card.
 * Cancel Task then asks why, and Reassign shows its form, in that same place.
 *
 * Returns the link and the expanding panel separately: the host puts the link in its action
 * row and the panel directly under that row.
 */
export function useTaskMoreActions({ row, disabled = false, onResolved, onReassignmentBusyChange }: {
  row: { deviceId: string; employeeId: string; sessionId: string; taskId?: string; ticketId?: string };
  disabled?: boolean;
  onResolved: () => void;
  onReassignmentBusyChange?: (busy: boolean) => void;
}): { trigger: ReactNode; panel: ReactNode } {
  const { deviceId, employeeId, sessionId, taskId } = row;
  const scope = { deviceId, employeeId, sessionId };
  const ticket = row.ticketId?.trim().toUpperCase() || undefined;
  const label = ticket ?? 'the task';
  const cancelTaskChat = useCancelTaskChat(deviceId ? { deviceId, employeeId } : undefined);
  const updateTask = useUpdateTask(deviceId ? { deviceId } : undefined);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<'actions' | 'cancel' | 'reassign'>('actions');
  const [busy, setBusy] = useState<'cancel' | 'reassign' | 'complete' | 'send' | null>(null);
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);
  const inFlight = useRef(false);
  const continueRequest = useRef<string | null>(null);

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
  const sendContinue = async () => {
    if (inFlight.current || !taskId) return;
    inFlight.current = true;
    setBusy('send');
    setOutcome({ action: 'send', result: 'pending', message: `Sending Continue to ${label}…` });
    try {
      const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
      await sendTaskContinue(client, scope, continueRequest.current ??= crypto.randomUUID());
      continueRequest.current = null;
      setOutcome({ action: 'send', result: 'ok', message: `Sent Continue to ${label}.` });
    } catch (failure) {
      setOutcome(failedOutcome('send', 'Continue failed', failure));
    } finally {
      setBusy(null);
      inFlight.current = false;
    }
  };
  const finishReassignment = () => { setOpen(false); onResolved(); };
  const locked = disabled || Boolean(busy);
  const back = <button type="button" className={taskActionClass} disabled={Boolean(busy)} onClick={() => setStep('actions')}>Back</button>;

  const trigger = <button type="button" aria-expanded={open} disabled={locked} className={linkClass}
    onClick={() => { setOpen(value => !value); setStep('actions'); }}>
    Task Actions<ChevronDown size={14} aria-hidden="true" className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
  </button>;
  const panel = <>
      {open && <div data-swipe-ignore role="group" aria-label="Task actions" className="space-y-2">
        {step === 'actions' && <div className={`${rowClass} flex-wrap`}>
          <span className="group/cancel relative inline-flex">
            <button type="button" className={taskActionClass} disabled={locked || !taskId} onClick={() => setStep('cancel')}>{TASK_LIFECYCLE_ACTIONS[0].buttonTitle}</button>
            {!locked && taskId && <span className="invisible absolute left-0 top-full z-20 flex min-w-max gap-1 pt-1 group-focus-within/cancel:visible group-hover/cancel:visible" role="group" aria-label="Cancellation reasons">
              <span className="flex gap-1 rounded-lg bg-[var(--aglit-color-background)] p-1 shadow-lg">
                {taskCancellationReasons.map(({ resolution, label: reason }) => (
                  <button key={resolution} type="button" className={taskActionClass} onClick={() => cancel(resolution)}>{reason}</button>
                ))}
              </span>
            </span>}
          </span>
          <button type="button" className={taskActionClass} disabled={locked} onClick={() => setStep('reassign')}>{TASK_LIFECYCLE_ACTIONS[1].buttonTitle}</button>
          <button type="button" className={`${taskActionClass} gap-1.5`} disabled={locked || !taskId} onClick={complete}>
            <Check size={15} className="shrink-0" aria-hidden="true" />{busy === 'complete' ? 'Completing…' : TASK_LIFECYCLE_ACTIONS[2].buttonTitle}</button>
          {taskId && <button type="button" className={taskActionClass} disabled={locked} onClick={() => void sendContinue()}>Continue</button>}
          {!taskId && <span className="min-w-0 truncate text-[11px] text-[var(--aglit-color-secondary)]">{noTask}</span>}
        </div>}
        {step === 'cancel' && <div className={`${rowClass} flex-wrap`}>
          <span className="text-xs text-[var(--aglit-color-secondary)]">Why cancel?</span>
          {taskCancellationReasons.map(({ resolution, label: reason }) => (
            <button key={resolution} type="button" className={taskActionClass} disabled={locked} onClick={() => cancel(resolution)}>{reason}</button>
          ))}
          <button type="button" className={taskActionClass} disabled={locked} onClick={() => cancel('cancelled')}>Skip reason</button>
          {back}
        </div>}
        {step === 'reassign' && <TaskReassignForm inline trailing={back} scope={scope} taskId={taskId} disabled={disabled || Boolean(busy && busy !== 'reassign')}
            onBusyChange={value => {
              inFlight.current = value;
              setBusy(value ? 'reassign' : null);
              onReassignmentBusyChange?.(value);
            }}
            onAccepted={onReassignmentBusyChange ? finishReassignment : undefined}
            onCompleted={onReassignmentBusyChange ? undefined : finishReassignment} ticket={ticket} onOutcome={setOutcome} />}
      </div>}
      <ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} />
  </>;
  return { trigger, panel };
}
