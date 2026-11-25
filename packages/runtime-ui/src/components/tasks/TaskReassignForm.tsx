import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { executeTool } from '../../hooks/useToolsAPI';
import { primaryApprovalActionClass } from '../approvalActionStyles';
import { ActionResultLine, actionFailure, failedOutcome, type ActionOutcome } from '../notifications/ActionResultLine';

const selectClass = 'mt-1 block min-h-9 w-full rounded-md border border-neutral-300 bg-white px-2 text-sm text-neutral-950';

export type TaskReassignScope = { deviceId: string; employeeId: string; sessionId: string };

/** Why a computer that did not answer the employee list cannot take work, in plain words. */
const unavailableReason = (advisory: unknown) => {
  const text = typeof advisory === 'string' ? advisory : '';
  if (text.includes('enrollment_pairing_required')) return 'needs pairing with this computer again';
  if (/HTTP 40[13]|denied/i.test(text)) return 'did not accept this computer';
  return 'not reachable right now';
};

/**
 * Hands a task, or a plain chat without one, to another employee: pick who,
 * optionally a model and effort. Shared by the stuck-employee notification and chat settings.
 */
export function TaskReassignForm({ scope, taskId, disabled = false, reason, onBusyChange, onPendingChange, onCompleted, ticket, onOutcome, onSend, className }: {
  scope: TaskReassignScope;
  /** Absent for a plain chat: the chat in scope is reassigned as its own task. */
  taskId?: string;
  disabled?: boolean;
  reason?: string;
  onBusyChange?: (busy: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
  onCompleted?: () => void;
  /** Named in the result line and its attributes, e.g. "EFTO-276". */
  ticket?: string;
  /** When given, progress, result and error are shown by the caller's result line instead of this form's. */
  onOutcome?: (outcome: ActionOutcome | null) => void;
  /** When given, the handoff runs behind the next card: the caller moves on at once and puts it back on failure. */
  onSend?: (task: () => Promise<void>) => void;
  className?: string;
}) {
  const { deviceId, employeeId } = scope;
  const [destination, setDestination] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState<'' | 'low' | 'medium' | 'high' | 'xhigh'>('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);
  const transfer = useRef<{ fingerprint: string; id: string } | null>(null);
  // A plain chat gets its task ID from the first reply; retries then name that task.
  const adoptedTaskId = useRef('');
  const noun = taskId ? 'task' : 'chat';
  const directory = useQuery({
    // The destinations depend on the computer and the current employee, not on
    // the chat, so every chat of that employee shares one read.
    queryKey: ['stuck-employee-destinations', deviceId, employeeId],
    retry: false, staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const result = await executeTool({ toolName: 'p1_employee', args: { action: 'list' }, ...scope,
        persistExecution: false, signal, x_aglit_ai_tool_reason: 'Read reassignment destinations' });
      if (!result.success || !result.data) throw new Error('Could not load employees.');
      const candidates = new Map<string, { name: string; deviceId: string }>();
      const ambiguous = new Set<string>();
      for (const entry of [...(result.data.teammates ?? []), ...result.data.employees]) {
        if (!entry.device_id || entry.device_id === deviceId || entry.employee_id === employeeId) continue;
        const current = candidates.get(entry.employee_id);
        if (current && current.deviceId !== entry.device_id) ambiguous.add(entry.employee_id);
        candidates.set(entry.employee_id, { name: entry.name, deviceId: entry.device_id });
      }
      // Computers that did not answer are listed disabled with the reason, never hidden.
      const unavailable = new Map<string, { name: string; reason: string }>();
      const reported = (result.data as { unavailable_devices?: Array<{ device_id?: string; device_name?: string; advisory?: string }> }).unavailable_devices;
      for (const entry of reported ?? []) {
        if (!entry.device_id || entry.device_id === deviceId || !entry.device_name?.trim()) continue;
        unavailable.set(entry.device_id, { name: entry.device_name.trim(), reason: unavailableReason(entry.advisory) });
      }
      return {
        employees: [...candidates].filter(([id]) => !ambiguous.has(id)).sort((left, right) => left[1].name.localeCompare(right[1].name)),
        unavailable: [...unavailable].sort((left, right) => left[1].name.localeCompare(right[1].name)),
      };
    },
  });
  const show = (next: ActionOutcome | null) => onOutcome ? onOutcome(next) : setOutcome(next);

  const reassign = async () => {
    if (busy || !destination) return;
    if (onSend) {
      const modelId = model.trim();
      const request = crypto.randomUUID();
      onSend(async () => {
        const result = await executeTool({ toolName: 'p1_employee', args: {
          action: 'reassign_task', task_id: taskId || undefined, session_id: taskId ? undefined : scope.sessionId,
          employee_id: destination, request_id: request,
          reason: reason ?? 'Take over the original chat and continue its remaining to-dos.',
          ...(modelId ? { model: modelId } : {}), ...(effort ? { reasoning_effort: effort } : {}),
        }, ...scope, x_aglit_ai_tool_reason: `Reassign the original ${noun}` });
        // An accepted transfer that is still in flight finishes on the computers; only a refusal comes back.
        if (!result.success || typeof result.data?.task_id !== 'string' || !result.data.task_id ||
            (taskId && result.data.task_id !== taskId) || result.data.request_id !== request)
          throw new Error(result.error || `The ${noun} reassignment could not be confirmed.`);
      });
      return;
    }
    setBusy(true); onBusyChange?.(true);
    const label = ticket ?? `the ${noun}`;
    const to = directory.data?.employees.find(([id]) => id === destination)?.[1].name;
    show({ action: 'reassign', result: 'pending', message: `${pending ? 'Checking the transfer of' : 'Reassigning'} ${label}…` });
    try {
      const modelId = model.trim();
      const knownTaskId = taskId || adoptedTaskId.current;
      const fingerprint = JSON.stringify([destination, modelId, effort]);
      if (transfer.current?.fingerprint !== fingerprint) transfer.current = { fingerprint, id: crypto.randomUUID() };
      const result = await executeTool({ toolName: 'p1_employee', args: {
        action: 'reassign_task', task_id: knownTaskId || undefined,
        session_id: knownTaskId ? undefined : scope.sessionId,
        employee_id: destination, request_id: transfer.current.id,
        reason: reason ?? 'Take over the original chat and continue its remaining to-dos.',
        ...(modelId ? { model: modelId } : {}), ...(effort ? { reasoning_effort: effort } : {}),
      }, ...scope, x_aglit_ai_tool_reason: `Reassign the original ${noun}` });
      if (!result.success || typeof result.data?.task_id !== 'string' || !result.data.task_id ||
          (knownTaskId && result.data.task_id !== knownTaskId) || result.data.request_id !== transfer.current.id)
        throw actionFailure(result.error || `The ${noun} reassignment could not be confirmed.`, result.code ?? (result.success ? 'unconfirmed' : undefined));
      adoptedTaskId.current = result.data.task_id;
      const completed = result.data.status === 'completed';
      setPending(!completed); onPendingChange?.(!completed);
      show(completed ? { action: 'reassign', result: 'ok', message: `Reassigned ${label}${to ? ` to ${to}` : ''}.` }
        : { action: 'reassign', result: 'pending', message: `Transfer of ${label}${to ? ` to ${to}` : ''} is pending. Check its status here.` });
      if (completed) onCompleted?.();
    } catch (failure) {
      show(failedOutcome('reassign', 'Reassign failed', failure));
    } finally {
      setBusy(false); onBusyChange?.(false);
    }
  };

  const locked = disabled || busy;
  return <form className={className ?? 'space-y-2 rounded-xl border border-neutral-200 bg-white/70 p-2 dark:border-white/10 dark:bg-white/5'}
    onSubmit={event => { event.preventDefault(); void reassign(); }}>
    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300">Employee
      <select className={selectClass} value={destination} disabled={locked || pending || directory.isPending}
        onChange={event => setDestination(event.target.value)} required>
        <option value="">{directory.isPending ? 'Loading employees…' : 'Choose an employee'}</option>
        {directory.data?.employees.map(([id, employee]) => <option key={id} value={id}>{employee.name}</option>)}
        {directory.data?.unavailable.map(([id, computer]) =>
          <option key={'unavailable:' + id} value="" disabled>{computer.name} ({computer.reason})</option>)}
      </select>
    </label>
    {directory.isError && <p role="alert" className="text-xs text-red-700 dark:text-red-400">Could not load employees.</p>}
    {directory.data?.employees.length === 0 && <p className="text-xs text-neutral-600 dark:text-neutral-400">No other enrolled employees are available.</p>}
    <div className="grid grid-cols-2 gap-2">
      <label className="min-w-0 text-xs font-medium text-neutral-700 dark:text-neutral-300">Model
        <input className={selectClass} value={model} maxLength={120} placeholder="Default model"
          disabled={locked || pending} onChange={event => setModel(event.target.value)} />
      </label>
      <label className="min-w-0 text-xs font-medium text-neutral-700 dark:text-neutral-300">Effort
        <select className={selectClass} value={effort} disabled={locked || pending} onChange={event => setEffort(event.target.value as typeof effort)}>
          <option value="">Default effort</option><option value="low">Low</option><option value="medium">Medium</option>
          <option value="high">High</option><option value="xhigh">Extra high</option>
        </select>
      </label>
    </div>
    <button type="submit" disabled={locked || !destination} className={primaryApprovalActionClass}>
      {busy ? (pending ? 'Checking transfer…' : 'Reassigning…') : pending ? 'Check status' : `Reassign ${noun}`}
    </button>
    {/* Result and error sit under the button in space that is always reserved. */}
    {!onOutcome && <ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} />}
  </form>;
}
