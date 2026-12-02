import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import { TASK_LIFECYCLE_ACTIONS } from '@aglit-ai/types';
import type { SendNotificationAction } from '../approvalOversightModel';
import { RuntimeAPI } from '../../api/runtime-api';
import { ActionResultLine, failedOutcome, type ActionOutcome } from './ActionResultLine';
import { useCancelTaskChat, useUpdateTask } from '../../hooks/useTasks';
import { humanReviewCompletion, taskCancellationReasons, type TaskCancellationResolution } from '../tasks/taskStatus';
import { TaskReassignForm } from '../tasks/TaskReassignForm';
import { sendTaskContinue } from '../tasks/TaskContinueButton';
import { AnchoredMenu } from '../AnchoredMenu';
import { glassButtonClass } from '../glass/LiquidGlass';

/** The compact button every card's task actions use. */
export const taskActionClass = `${glassButtonClass} min-h-11 min-w-0 whitespace-nowrap !px-2 !text-[11px] sm:!text-xs`;
/** A text link, so the card's own decision stays the only prominent control. */
const linkClass = 'inline-flex min-h-9 items-center gap-1 whitespace-nowrap text-xs font-medium ' +
  'text-[var(--aglit-color-secondary)] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 ' +
  'disabled:cursor-not-allowed disabled:opacity-50';
const menuItemClass = 'flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-medium ' +
  'hover:bg-[var(--aglit-color-raised)] focus-visible:bg-[var(--aglit-color-raised)] focus-visible:outline-none ' +
  'disabled:cursor-not-allowed disabled:opacity-50';
const noTask = 'This chat has no task to complete or cancel.';

/** Floating task controls and the result line rendered by the card. */
export function useTaskMoreActions({ row, disabled = false, onResolved, onSend }: {
  row: { deviceId: string; employeeId: string; sessionId: string; taskId?: string; ticketId?: string };
  disabled?: boolean;
  onResolved: () => void;
  onSend?: SendNotificationAction;
}): { trigger: ReactNode; panel: ReactNode } {
  const { deviceId, employeeId, sessionId, taskId } = row;
  const scope = { deviceId, employeeId, sessionId };
  const ticket = row.ticketId?.trim().toUpperCase() || undefined;
  const label = ticket ?? 'the task';
  const cancelTaskChat = useCancelTaskChat(deviceId ? { deviceId, employeeId } : undefined);
  const updateTask = useUpdateTask(deviceId ? { deviceId } : undefined);
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const firstReasonRef = useRef<HTMLButtonElement>(null);
  const pinned = useRef(false);
  const focusMenu = useRef(false);
  const focusReasons = useRef(false);
  const hoverTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  const [step, setStep] = useState<'actions' | 'cancel' | 'reassign'>('actions');
  const [busy, setBusy] = useState<'cancel' | 'reassign' | 'complete' | 'send' | null>(null);
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);
  const inFlight = useRef(false);
  const continueRequest = useRef<string | null>(null);

  const run = async (action: 'cancel' | 'complete', doing: string, failed: string, work: () => Promise<void>) => {
    if (disabled || inFlight.current) return;
    setOpen(false);
    pinned.current = false;
    if (onSend) { onSend(work, failed); return; }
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
    if (!taskId) return;
    const task = await updateTask.mutateAsync({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion });
    if (task.id !== taskId || (task.status !== 'completed' && task.status !== 'cancelled')) {
      throw new Error('Task completion could not be confirmed.');
    }
  });
  const sendContinue = async () => {
    if (disabled || inFlight.current || !taskId) return;
    const send = (requestId: string) => sendTaskContinue(new RuntimeAPI({ context: 'remote', employeeId, sessionId }), scope, requestId);
    setOpen(false);
    pinned.current = false;
    if (onSend) { onSend(send, 'Continue failed', 'continue'); return; }
    inFlight.current = true;
    setBusy('send');
    setOutcome({ action: 'send', result: 'pending', message: `Sending Continue to ${label}…` });
    try {
      await send(continueRequest.current ??= crypto.randomUUID());
      continueRequest.current = null;
      setOutcome({ action: 'send', result: 'ok', message: `Sent Continue to ${label}.` });
    } catch (failure) {
      setOutcome(failedOutcome('send', 'Continue failed', failure));
    } finally {
      setBusy(null);
      inFlight.current = false;
    }
  };
  const locked = disabled || Boolean(busy);
  const stopHoverClose = () => window.clearTimeout(hoverTimer.current);
  const closeMenu = (restoreFocus = true) => {
    if (inFlight.current) return;
    stopHoverClose();
    pinned.current = false;
    focusMenu.current = false;
    focusReasons.current = false;
    setOpen(false);
    if (restoreFocus) anchorRef.current?.focus();
  };
  const openMenu = (pin = false) => {
    if (locked) return;
    stopHoverClose();
    if (!open) setStep('actions');
    if (pin) {
      pinned.current = true;
      focusMenu.current = !open;
    }
    setOpen(true);
    if (pin && open) cancelRef.current?.focus();
  };
  const scheduleHoverClose = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || pinned.current) return;
    stopHoverClose();
    hoverTimer.current = window.setTimeout(() => closeMenu(false), 160);
  };
  const hoverMainItem = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && step === 'cancel') setStep('actions');
  };
  const showReasons = (focus: boolean) => {
    setStep('cancel');
    if (focus) {
      pinned.current = true;
      if (firstReasonRef.current) firstReasonRef.current.focus();
      else focusReasons.current = true;
    }
  };
  const backFromReasons = () => {
    setStep('actions');
    if (cancelRef.current) cancelRef.current.focus();
    else focusMenu.current = true;
  };
  const trigger = <button ref={anchorRef} type="button" aria-expanded={open} aria-controls={open ? menuId : undefined}
    disabled={locked} className={linkClass}
    onPointerEnter={event => { if (event.pointerType === 'mouse') openMenu(); }} onPointerLeave={scheduleHoverClose}
    onKeyDown={event => {
      if (event.key !== 'ArrowDown') return;
      event.preventDefault();
      openMenu(true);
    }}
    onClick={() => { if (open && pinned.current) closeMenu(); else openMenu(true); }}>
    Task Actions<ChevronDown size={14} aria-hidden="true" className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
  </button>;
  const panel = <>
    <AnchoredMenu isOpen={open} onClose={closeMenu} anchorRef={anchorRef} side="top" align="start"
      offset={4} viewportPadding={8} mobilePresentation="popover" zIndex={100141} anchorInteractive
      onPanelPointerEnter={stopHoverClose} onPanelPointerLeave={scheduleHoverClose}
      widthClassName={step === 'reassign' ? 'w-[27rem]' : step === 'cancel' ? 'w-[20rem]' : 'w-40'} bodyClassName="p-1">
      <div id={menuId} data-swipe-ignore className="min-w-0">
        {step === 'reassign' ? <TaskReassignForm inline scope={scope} taskId={taskId} disabled={disabled || Boolean(busy && busy !== 'reassign')}
          trailing={<button type="button" className={taskActionClass} disabled={Boolean(busy)} onClick={backFromReasons}>Back</button>}
          onBusyChange={value => { inFlight.current = value; setBusy(value ? 'reassign' : null); }}
          onSend={onSend} onCompleted={() => { pinned.current = false; setOpen(false); onResolved(); }} ticket={ticket} onOutcome={setOutcome} />
        : <div className={step === 'cancel' ? 'grid grid-cols-2 items-start' : undefined}>
          <div role="group" aria-label="Task actions" className="min-w-0">
            <button ref={node => {
              cancelRef.current = node;
              if (!node || !focusMenu.current) return;
              focusMenu.current = false;
              (node.disabled ? node.parentElement?.querySelector<HTMLButtonElement>('button:not(:disabled)') : node)?.focus();
            }} type="button" className={`${menuItemClass} text-[var(--aglit-color-danger)]`}
              disabled={locked || !taskId} aria-expanded={step === 'cancel'} aria-controls={step === 'cancel' ? `${menuId}-cancel` : undefined}
              onPointerEnter={event => { if (event.pointerType === 'mouse' && step !== 'cancel') showReasons(false); }}
              onKeyDown={event => {
                if (event.key !== 'ArrowRight') return;
                event.preventDefault();
                showReasons(true);
              }}
              onClick={() => showReasons(true)}>
              {TASK_LIFECYCLE_ACTIONS[0].buttonTitle}<ChevronRight size={14} className="ml-auto shrink-0" aria-hidden="true" />
            </button>
            <button type="button" className={menuItemClass} disabled={locked} onPointerEnter={hoverMainItem}
              onClick={() => { pinned.current = true; setStep('reassign'); }}>{TASK_LIFECYCLE_ACTIONS[1].buttonTitle}</button>
            <button type="button" className={menuItemClass} disabled={locked || !taskId} onPointerEnter={hoverMainItem} onClick={complete}>
              <Check size={14} className="shrink-0" aria-hidden="true" />{TASK_LIFECYCLE_ACTIONS[2].buttonTitle}
            </button>
            {taskId && <button type="button" className={menuItemClass} disabled={locked} onPointerEnter={hoverMainItem} onClick={() => void sendContinue()}>Continue</button>}
            {!taskId && <p className="px-3 pb-2 text-xs text-[var(--aglit-color-secondary)]">{noTask}</p>}
          </div>
          {step === 'cancel' && <div id={`${menuId}-cancel`} role="group" aria-label="Cancellation reasons"
            className="min-w-0 border-l border-[var(--aglit-color-border)] pl-1"
            onKeyDown={event => {
              if (event.key !== 'ArrowLeft') return;
              event.preventDefault();
              backFromReasons();
            }}>
            {taskCancellationReasons.map(({ resolution, label: reason }, index) => (
              <button key={resolution} ref={index === 0 ? node => {
                firstReasonRef.current = node;
                if (!node || !focusReasons.current) return;
                focusReasons.current = false;
                node.focus();
              } : undefined} type="button" className={menuItemClass} disabled={locked} onClick={() => cancel(resolution)}>{reason}</button>
            ))}
            <button type="button" className={menuItemClass} disabled={locked} onClick={() => cancel('cancelled')}>Skip reason</button>
          </div>}
        </div>}
      </div>
    </AnchoredMenu>
    {outcome && <ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} />}
  </>;
  return { trigger, panel };
}
