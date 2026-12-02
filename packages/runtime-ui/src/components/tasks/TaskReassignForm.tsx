import { useRef, useState, type ReactNode } from 'react';
import { glassButtonClass, glassPrimaryClass } from '../glass/LiquidGlass';
import type { ProviderModelSettings } from '@aglit-ai/types';
import { ChatModelPicker } from '../chat/shared/ChatModelPicker';
import { peekRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { RemoteEmployeeSelector } from '../aglit/RemoteEmployeeSelector';
import { getDeviceEmployeeEmployeeId, toEmployeeNameFromDevice } from '../aglit/RemoteEmployeeSelector.model';
import type { RemoteHeaderDeviceOption } from '../aglit/RemoteDeviceSelector';
import { Dialog } from '../Dialog';
import { useQuery } from '@tanstack/react-query';
import { executeTool } from '../../hooks/useToolsAPI';
import { primaryApprovalActionClass } from '../approvalActionStyles';
import { ActionResultLine, actionFailure, failedOutcome, type ActionOutcome } from '../notifications/ActionResultLine';

const selectClass = 'mt-1 block min-h-11 w-full rounded-md border border-[var(--aglit-color-border)] bg-[rgb(var(--aglit-color-surface-rgb))] px-2 text-sm text-[var(--aglit-color-text)] [color-scheme:light] dark:[color-scheme:dark]';

// The bar's dropdowns draw their own arrow, so it has room on its right; the native one touches the border.
const barSelectClass = 'h-8 min-w-0 appearance-none rounded-md border border-[var(--aglit-line-soft)] bg-white pl-2 pr-6 text-xs shadow-sm [field-sizing:content] dark:bg-neutral-900';
const barSelectArrow = {
  backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23888' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 4.5 6 7.5 9 4.5'/%3E%3C/svg%3E")`,
  backgroundRepeat: 'no-repeat', backgroundPosition: 'right 0.45rem center', backgroundSize: '0.7rem',
} as const;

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
export function TaskReassignForm({ scope, taskId, currentEmployeeName, disabled = false, reason, onBusyChange, onPendingChange, onCompleted, ticket, onOutcome, onSend, className, compact = false, inline = false, trailing, initialSelection, modelDefaults, onSaveModel, currentCompaction }: {
  scope: Omit<TaskReassignScope, 'deviceId'> & { deviceId?: string };
  currentEmployeeName?: string;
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
  compact?: boolean;
  /** One row: employee, the chat input's model and reasoning picker, Confirm. Nothing is sent until Confirm. */
  inline?: boolean;
  /** Shown at the end of the inline row, e.g. Back. */
  trailing?: ReactNode;
  /** The chat's current model and reasoning level, shown before anything is picked. */
  initialSelection?: ProviderModelSettings | null;
  modelDefaults?: ProviderModelSettings | null;
  /** The chat's saved compaction window in tokens; absent means the provider default. */
  currentCompaction?: number | null;
  /** The chat's own model save (it also updates the open chat); the bar saves directly without it. */
  onSaveModel?: (selection: ProviderModelSettings) => Promise<void>;
}) {
  const { deviceId, employeeId } = scope;
  // Inline starts on the chat's own employee: Confirm then changes the model without moving the chat.
  const [destination, setDestination] = useState(inline ? employeeId : '');
  const [selection, setSelection] = useState<ProviderModelSettings>(initialSelection ?? {});
  const [savedSelection, setSavedSelection] = useState(JSON.stringify(initialSelection ?? {}));
  const modelChanged = JSON.stringify(selection) !== savedSelection;
  // The compaction window in tokens; '' is the provider default.
  const [compaction, setCompaction] = useState(currentCompaction ? String(currentCompaction) : '');
  const [savedCompaction, setSavedCompaction] = useState(compaction);
  const compactionChanged = compaction !== savedCompaction;
  const model = selection.chatModel ?? '';
  const effort = selection.reasoningEffort;
  const [busy, setBusy] = useState(false);
  const transferBusy = useRef(false);
  const [pending, setPending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);
  const transfer = useRef<{ fingerprint: string; id: string } | null>(null);
  // A plain chat gets its task ID from the first reply; retries then name that task.
  const adoptedTaskId = useRef('');
  const noun = taskId ? 'task' : 'chat';
  const directory = useQuery({
    // The destinations depend on the computer and the current employee, not on
    // the chat, so every chat of that employee shares one read.
    queryKey: ['stuck-employee-destinations', deviceId, employeeId],
    retry: 1, staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const result = await executeTool({ toolName: 'p1_employee', args: { action: 'list' }, ...scope,
        persistExecution: false, signal, x_aglit_ai_tool_reason: 'Read reassignment destinations' });
      if (!result.success || !result.data) throw new Error('Could not load employees.');
      const candidates = new Map<string, { name: string; deviceId: string }>();
      const ambiguous = new Set<string>();
      // Employees that cannot take this chat stay listed, disabled, with the reason.
      const blocked = new Map<string, { name: string; reason: string }>();
      const sourceDeviceId = deviceId ?? result.data.self?.device_id;
      for (const entry of [...(result.data.teammates ?? []), ...result.data.employees]) {
        if (entry.employee_id === employeeId) continue;
        if (!entry.device_id || entry.device_id === sourceDeviceId) {
          blocked.set(entry.employee_id, { name: entry.name, reason: entry.device_id ? 'same computer as this chat' : 'no enrolled computer' });
          continue;
        }
        const current = candidates.get(entry.employee_id);
        if (current && current.deviceId !== entry.device_id) ambiguous.add(entry.employee_id);
        candidates.set(entry.employee_id, { name: entry.name, deviceId: entry.device_id });
      }
      // Computers that did not answer are listed disabled with the reason, never hidden.
      const unavailable = new Map<string, { name: string; reason: string }>();
      const reported = (result.data as { unavailable_devices?: Array<{ device_id?: string; device_name?: string; advisory?: string }> }).unavailable_devices;
      for (const entry of reported ?? []) {
        if (!entry.device_id || entry.device_id === sourceDeviceId || !entry.device_name?.trim()) continue;
        unavailable.set(entry.device_id, { name: entry.device_name.trim(), reason: unavailableReason(entry.advisory) });
      }
      return {
        currentEmployeeName: result.data.self?.employee_id === employeeId ? result.data.self.name : undefined,
        employees: [...candidates].filter(([id]) => !ambiguous.has(id)).sort((left, right) => left[1].name.localeCompare(right[1].name)),
        blocked: [
          ...[...blocked].filter(([id]) => !candidates.has(id)),
          ...[...ambiguous].map(id => [id, { name: candidates.get(id)?.name ?? id, reason: 'listed on more than one computer' }] as const),
        ].sort((left, right) => left[1].name.localeCompare(right[1].name)),
        unavailable: [...unavailable].sort((left, right) => left[1].name.localeCompare(right[1].name)),
      };
    },
  });
  // The device inventory the new-chat employee selector already holds lists everyone at once;
  // the computer's own answer replaces it and adds why an employee cannot take the work.
  const seeded = (() => {
    if (!inline || directory.data) return undefined;
    const cached = (peekRemoteDeviceInventory() as { devices?: RemoteHeaderDeviceOption[] } | null | undefined)?.devices;
    if (!cached?.length) return undefined;
    const people = cached.map(device => [getDeviceEmployeeEmployeeId(device) || '', { name: toEmployeeNameFromDevice(device), deviceId: device.deviceId }] as [string, { name: string; deviceId: string }])
      .filter(([id, entry]) => id && entry.deviceId);
    return {
      currentEmployeeName: people.find(([id]) => id === employeeId)?.[1].name,
      employees: people.filter(([id, entry]) => id !== employeeId && entry.deviceId !== deviceId).sort((left, right) => left[1].name.localeCompare(right[1].name)),
      blocked: [] as Array<readonly [string, { name: string; reason: string }]>,
      unavailable: [] as Array<[string, { name: string; reason: string }]>,
    };
  })();
  const listing = directory.data ?? seeded;
  const show = (next: ActionOutcome | null) => onOutcome ? onOutcome(next) : setOutcome(next);

  const reassign = async (destinationId = destination) => {
    if (disabled || transferBusy.current || !destinationId) return;
    if (onSend) {
      const modelId = model.trim();
      const request = crypto.randomUUID();
      onSend(async () => {
        const result = await executeTool({ toolName: 'p1_employee', args: {
          action: 'reassign_task', task_id: taskId || undefined, session_id: taskId ? undefined : scope.sessionId,
          employee_id: destinationId, request_id: request,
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
    transferBusy.current = true;
    setBusy(true); onBusyChange?.(true);
    const label = ticket ?? `the ${noun}`;
    const to = directory.data?.employees.find(([id]) => id === destinationId)?.[1].name;
    show({ action: 'reassign', result: 'pending', message: `${pending ? 'Checking the transfer of' : 'Reassigning'} ${label}…` });
    try {
      const modelId = model.trim();
      const knownTaskId = taskId || adoptedTaskId.current;
      const fingerprint = JSON.stringify([destinationId, modelId, effort]);
      if (transfer.current?.fingerprint !== fingerprint) transfer.current = { fingerprint, id: crypto.randomUUID() };
      const result = await executeTool({ toolName: 'p1_employee', args: {
        action: 'reassign_task', task_id: knownTaskId || undefined,
        session_id: knownTaskId ? undefined : scope.sessionId,
        employee_id: destinationId, request_id: transfer.current.id,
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
      transferBusy.current = false;
      setBusy(false); onBusyChange?.(false);
    }
  };

  const locked = disabled || busy;
  const keepsEmployee = inline && destination === employeeId;
  const changeModelHere = async () => {
    if (disabled || transferBusy.current) return;
    transferBusy.current = true;
    setBusy(true); onBusyChange?.(true);
    show({ action: 'reassign', result: 'pending', message: 'Saving the model…' });
    try {
      // Only what was picked is sent, so an untouched dropdown leaves that setting as it is.
      const compactionPatch = compactionChanged ? { autoCompactTokens: compaction ? Number(compaction) : null } : {};
      if (modelChanged && onSaveModel) await onSaveModel(selection);
      if ((modelChanged && !onSaveModel) || compactionChanged) {
        const result = await executeTool({ toolName: 'p1_chat', args: {
          action: 'set_provider_settings', employee_id: employeeId, session_id: scope.sessionId,
          provider_settings: { ...(modelChanged && !onSaveModel ? selection : {}), ...compactionPatch },
        }, ...scope, x_aglit_ai_tool_reason: 'Save chat model settings' });
        if (!result.success) throw new Error(result.error || 'Could not save chat model settings.');
      }
      setSavedSelection(JSON.stringify(selection));
      setSavedCompaction(compaction);
      show({ action: 'reassign', result: 'ok', message: 'Settings updated for this chat.' });
    } catch (failure) {
      show(failedOutcome('reassign', 'Model change failed', failure));
    } finally {
      transferBusy.current = false;
      setBusy(false); onBusyChange?.(false);
    }
  };
  const target = listing?.employees.find(([id]) => id === destination)?.[1];
  if (compact) {
    const roster = (peekRemoteDeviceInventory() as { devices?: RemoteHeaderDeviceOption[] } | null | undefined)?.devices ?? [];
    const selectedDeviceId = deviceId ?? roster.find(device => getDeviceEmployeeEmployeeId(device) === employeeId)?.deviceId ?? `agent:${employeeId}`;
    const available = new Map(directory.data?.employees.map(([id, entry]) => [entry.deviceId, id]));
    const devices = new Map(roster.map(device => [device.deviceId, device]));
    for (const [id, entry] of directory.data?.employees ?? []) {
      if (!devices.has(entry.deviceId)) devices.set(entry.deviceId, { deviceId: entry.deviceId, employeeId: id, deviceName: entry.name });
    }
    for (const [id, entry] of directory.data?.unavailable ?? []) {
      if (!devices.has(id)) devices.set(id, { deviceId: id, deviceName: entry.name });
    }
    if (!devices.has(selectedDeviceId)) devices.set(selectedDeviceId, {
      deviceId: selectedDeviceId, employeeId, deviceName: directory.data?.currentEmployeeName || currentEmployeeName || 'Current employee',
    });
    const completed = outcome?.result === 'ok';
    return <>
      <RemoteEmployeeSelector devices={[...devices.values()]} selectedDeviceId={selectedDeviceId}
        reassignment={{ disabled: locked || pending || completed, unavailableReason: id => {
          if (available.has(id)) return undefined;
          const candidate = devices.get(id);
          return directory.data?.blocked.find(([employee]) => candidate && employee === getDeviceEmployeeEmployeeId(candidate))?.[1].reason
            ?? directory.data?.unavailable.find(([device]) => device === id)?.[1].reason
            ?? (directory.isPending ? 'Checking availability…' : 'Not available for reassignment');
        } }}
        onRefreshDevices={async () => { if (directory.isError || directory.isStale) await directory.refetch(); }}
        onSelectDevice={id => {
          const employee = available.get(id);
          if (!employee) return;
          setDestination(employee);
          setSelection({});
          show(null);
          setConfirmOpen(true);
        }} />
      {(pending || completed) && !confirmOpen && <button type="button" className="text-xs underline" onClick={() => setConfirmOpen(true)}>
        {completed ? 'Transfer completed' : 'Check transfer status'}
      </button>}
      {confirmOpen && <Dialog isOpen title={`Reassign ${noun}${target ? ` to ${target.name}` : ''}`} maxWidth="sm" onClose={() => setConfirmOpen(false)}>
        <form className="space-y-3 p-4" onSubmit={event => { event.preventDefault(); if (model && !completed) void reassign(); }}>
          {!completed && <>
            <p className="text-sm">Choose a model for this chat on the destination computer. The destination uses its own authorized account.</p>
            {target && <ChatModelPicker key={destination} forReassignment employeeId={destination} deviceId={target.deviceId}
              disabled={locked || pending} value={selection} onChange={async next => setSelection(next)} />}
            <button type="submit" disabled={locked || !model || !target} className={primaryApprovalActionClass}>
              {busy ? 'Checking transfer…' : pending ? 'Check status' : `Reassign ${noun}`}
            </button>
          </>}
          {outcome && <ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} />}
        </form>
      </Dialog>}
    </>;
  }
  if (inline) return <form className={className ?? 'space-y-1'} onSubmit={event => { event.preventDefault(); void (keepsEmployee ? changeModelHere() : reassign()); }}>
    {/* The same two chips the chat input shows: employee, then model and reasoning. Nothing is sent until Confirm. */}
    <div className="flex flex-nowrap items-center justify-start gap-1 overflow-x-auto">
      <select aria-label="Employee" value={destination} disabled={locked || pending}
        className={`${barSelectClass} max-w-[45%]`} style={barSelectArrow}
        onChange={event => { setDestination(event.target.value); setSelection(event.target.value === employeeId ? JSON.parse(savedSelection) as ProviderModelSettings : {}); }}>
        <option value={employeeId}>{listing?.currentEmployeeName?.trim() || currentEmployeeName?.trim() || 'Current employee'}</option>
        {listing?.employees.map(([id, employee]) => <option key={id} value={id}>{employee.name}</option>)}
        {listing?.blocked.filter(([id]) => id !== employeeId).map(([id, employee]) => <option key={'blocked:' + id} value={'blocked:' + id} disabled>{employee.name} — {employee.reason}</option>)}
        {listing?.unavailable.map(([id, computer]) =>
          <option key={'unavailable:' + id} value={'unavailable:' + id} disabled>{computer.name} — {computer.reason}</option>)}
      </select>
      {keepsEmployee
        ? <ChatModelPicker key={destination} inline modelOnly employeeId={employeeId} deviceId={deviceId} defaults={modelDefaults}
          disabled={locked} value={selection} onChange={async next => setSelection(next)} />
        : target && <ChatModelPicker key={destination} inline modelOnly forReassignment employeeId={destination} deviceId={target.deviceId}
          disabled={locked || pending} value={selection} onChange={async next => setSelection(next)} />}
      <select aria-label="Reasoning level" value={selection.reasoningEffort ?? (keepsEmployee ? modelDefaults?.reasoningEffort : undefined) ?? ''} disabled={locked || pending || (!keepsEmployee && !target)}
        className={barSelectClass} style={barSelectArrow}
        onChange={event => setSelection((current: ProviderModelSettings) => ({ ...current, reasoningEffort: (event.target.value || undefined) as ProviderModelSettings['reasoningEffort'] }))}>
        <option value="">Reasoning</option>
        <option value="low">Low</option>
        <option value="medium">Medium</option>
        <option value="high">High</option>
        <option value="xhigh">Extra high</option>
      </select>
      {/* A hand-off does not carry the compaction window yet, so it is shown but not editable for another employee. */}
      <select aria-label="Compaction window" value={keepsEmployee ? compaction : savedCompaction} disabled={locked || !keepsEmployee}
        title={keepsEmployee ? 'Context size at which this chat compacts' : 'Set after the hand-off: a reassignment does not carry the compaction window yet'}
        className={barSelectClass} style={barSelectArrow}
        onChange={event => setCompaction(event.target.value)}>
        <option value="">Default compaction</option>
        {[...new Set([100_000, 150_000, 200_000, 300_000, 500_000, 1_000_000, ...(Number(savedCompaction) ? [Number(savedCompaction)] : [])])].sort((left, right) => left - right).map(tokens =>
          <option key={tokens} value={tokens}>{tokens >= 1_000_000 ? '1M' : `${tokens / 1000}K`} tokens</option>)}
      </select>
      {trailing}
      <button type="submit" className={`${glassButtonClass} ${glassPrimaryClass} ml-1 shrink-0`}
        disabled={locked || (keepsEmployee ? !modelChanged && !compactionChanged : !target)}>
        {busy ? (keepsEmployee ? 'Saving…' : pending ? 'Checking…' : 'Reassigning…') : pending ? 'Check status' : 'Reassign'}
      </button>
    </div>
    {directory.isError && !listing && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">Could not load employees.</p>}
    {/* No reserved line here: the bar is a popover, so an empty result would only add height. */}
    {!onOutcome && outcome && <ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} />}
  </form>;
  return <form className={className ?? 'space-y-2 rounded-xl border border-neutral-200 bg-white/70 p-2 dark:border-white/10 dark:bg-white/5'}
    onSubmit={event => { event.preventDefault(); void reassign(); }}>
    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300">Employee
      <select className={selectClass} value={destination} disabled={locked || pending || directory.isPending}
        onChange={event => { setDestination(event.target.value); setSelection({}); }} required>
        <option value="">{directory.isPending ? 'Loading employees…' : 'Choose an employee'}</option>
        {directory.data?.employees.map(([id, employee]) => <option key={id} value={id}>{employee.name}</option>)}
        {directory.data?.unavailable.map(([id, computer]) =>
          <option key={'unavailable:' + id} value="" disabled>{computer.name} ({computer.reason})</option>)}
      </select>
    </label>
    {directory.isError && <p role="alert" className="text-xs text-red-700 dark:text-red-400">Could not load employees.</p>}
    {directory.data?.employees.length === 0 && <p className="text-xs text-neutral-600 dark:text-neutral-400">No other enrolled employees are available.</p>}
    {target && <ChatModelPicker key={destination} forReassignment employeeId={destination} deviceId={target.deviceId}
      disabled={locked || pending} value={selection} onChange={async next => setSelection(next)} />}
    <button type="submit" disabled={locked || !destination} className={primaryApprovalActionClass}>
      {busy ? (pending ? 'Checking transfer…' : 'Reassigning…') : pending ? 'Check status' : `Reassign ${noun}`}
    </button>
    {/* Result and error sit under the button in space that is always reserved. */}
    {!onOutcome && <ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} />}
  </form>;
}
