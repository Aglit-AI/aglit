import { useId, useRef, useState } from 'react';
import { buildEmployeeChatPath } from '@aglit-ai/types';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { RuntimeAPI } from '../api/runtime-api';
import { executeTool } from '../hooks/useToolsAPI';
import { NotificationChatLink } from './NotificationChatLink';
import { primaryApprovalActionClass, secondaryApprovalActionClass } from './approvalActionStyles';
import type { OpenTodoChat } from './approvalOversightModel';

const selectClass = 'mt-1 block min-h-9 w-full rounded-md border border-neutral-300 bg-white px-2 text-sm text-neutral-950';

export function OversightStuckEmployee({ row, onOpen, onResolved }: {
  row: OpenTodoChat;
  onOpen: () => void;
  onResolved: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<'send' | 'terminate' | 'reassign' | null>(null);
  const [confirmTerminate, setConfirmTerminate] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [destination, setDestination] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState<'' | 'low' | 'medium' | 'high' | 'xhigh'>('');
  const [transferPending, setTransferPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<{ text: string; id: string } | null>(null);
  const inFlight = useRef(false);
  const transfer = useRef<{ fingerprint: string; id: string } | null>(null);
  const reassignPanel = useId();
  const { deviceId, employeeId, sessionId, taskId } = row;
  const scope = { deviceId, employeeId, sessionId };
  const directory = useQuery({
    queryKey: ['stuck-employee-destinations', deviceId, employeeId, sessionId],
    enabled: expanded, retry: false, staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const result = await executeTool({ toolName: 'p1_employee', args: { action: 'list' }, ...scope,
        persistExecution: false, signal, x_aglit_ai_tool_reason: 'Read reassignment destinations', x_aglit_ai_risk_score: 5 });
      if (!result.success || !result.data) throw new Error('Could not load employees.');
      const candidates = new Map<string, { name: string; deviceId: string }>();
      const ambiguous = new Set<string>();
      for (const entry of [...(result.data.teammates ?? []), ...result.data.employees]) {
        if (!entry.device_id || entry.device_id === deviceId || entry.employee_id === employeeId) continue;
        const current = candidates.get(entry.employee_id);
        if (current && current.deviceId !== entry.device_id) ambiguous.add(entry.employee_id);
        candidates.set(entry.employee_id, { name: entry.name, deviceId: entry.device_id });
      }
      return [...candidates].filter(([id]) => !ambiguous.has(id)).sort((left, right) => left[1].name.localeCompare(right[1].name));
    },
  });

  const runAction = async (action: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setError('');
    setNotice('');
    try { await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not complete the action.'); }
    finally { setBusy(null); inFlight.current = false; }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || inFlight.current || transferPending) return;
    if (request.current?.text !== text) request.current = { text, id: crypto.randomUUID() };
    const submission = request.current;
    await runAction('send', async () => {
      const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
      const result = await client.sendMessage(text, employeeId, sessionId, { deviceId, clientMessageId: submission.id });
      if (!result.success || result.sessionId !== sessionId) throw new Error('The clarification could not be confirmed.');
      setDraft('');
      setNotice('Clarification sent.');
      request.current = null;
      onResolved();
    });
  };

  const terminate = () => runAction('terminate', async () => {
    if (!taskId) return;
    const result = await executeTool({ toolName: 'p1_task', args: {
      action: 'cancel', taskId, complete_session_id: sessionId,
    }, ...scope, x_aglit_ai_tool_reason: 'Terminate the original task', x_aglit_ai_risk_score: 80,
      x_aglit_ai_approval_request: 'Complete this task and cancel its remaining to-dos?' });
    if (!result.success || result.data?.taskId !== taskId) throw new Error(result.error || 'Task termination could not be confirmed.');
    setConfirmTerminate(false);
    setNotice('Task completed; remaining to-dos cancelled.');
    onResolved();
  });

  const reassign = () => runAction('reassign', async () => {
    if (!taskId || !destination) return;
    const modelId = model.trim();
    const fingerprint = JSON.stringify([destination, modelId, effort]);
    if (transfer.current?.fingerprint !== fingerprint) transfer.current = { fingerprint, id: crypto.randomUUID() };
    const result = await executeTool({ toolName: 'p1_employee', args: {
      action: 'reassign_task', task_id: taskId, employee_id: destination, request_id: transfer.current.id,
      reason: 'Take over the original chat and continue its remaining to-dos.',
      ...(modelId ? { model: modelId } : {}), ...(effort ? { reasoning_effort: effort } : {}),
    }, ...scope, x_aglit_ai_tool_reason: 'Reassign the original task', x_aglit_ai_risk_score: 65 });
    if (!result.success || result.data?.task_id !== taskId || result.data.request_id !== transfer.current.id)
      throw new Error(result.error || 'Task reassignment could not be confirmed.');
    const completed = result.data.status === 'completed';
    setTransferPending(!completed);
    setNotice(completed ? 'Task reassigned.' : 'Transfer is pending. Check its status here.');
    if (completed) onResolved();
  });

  return <section className="min-w-0 space-y-2 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
    <h3 className="text-sm font-semibold text-neutral-950">The Employee is stuck</h3>
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-neutral-600">
      {!row.ticketId && taskId && <span className="break-all font-medium">{taskId}</span>}
      <NotificationChatLink compact {...row} href={buildEmployeeChatPath(employeeId, row)} onOpen={onOpen} />
      <span>{row.openTodoCount} open {row.openTodoCount === 1 ? 'to-do' : 'to-dos'}</span>
    </div>
    <form className="space-y-2" onSubmit={event => { event.preventDefault(); void send(); }}>
      <label className="block">
        <span className="sr-only">Your clarification</span>
        <textarea rows={2} value={draft} disabled={Boolean(busy || transferPending)} onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            if (!event.repeat && !busy && !transferPending && draft.trim()) event.currentTarget.form?.requestSubmit();
          }}
          placeholder="Write a clarification…"
          className="block w-full resize-y rounded-lg border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-950 focus:border-neutral-400 focus:outline-none focus:ring-1 focus:ring-neutral-400" />
      </label>
      <div className="flex items-center gap-2">
        <button type="submit" disabled={Boolean(busy || transferPending || !draft.trim())} className={`min-w-0 flex-1 ${primaryApprovalActionClass}`}>
          {busy === 'send' ? 'Sending…' : 'Send clarification'}
        </button>
        {taskId && <button type="button" disabled={Boolean(busy || transferPending)} onClick={() => setConfirmTerminate(value => !value)}
          aria-expanded={confirmTerminate} className={`${secondaryApprovalActionClass} shrink-0 bg-white`}>Terminate</button>}
      </div>
    </form>
    {confirmTerminate && <div className="space-y-2 rounded-md border border-neutral-200 bg-white p-2">
      <p className="text-xs text-neutral-700">Complete this task and cancel its remaining to-dos?</p>
      <button type="button" disabled={Boolean(busy || transferPending)} onClick={() => void terminate()} className={secondaryApprovalActionClass}>
        {busy === 'terminate' ? 'Terminating…' : 'Confirm termination'}
      </button>
    </div>}
    {taskId && <button type="button" aria-expanded={expanded} aria-controls={reassignPanel}
      disabled={Boolean(busy)} onClick={() => setExpanded(value => !value)}
      className="inline-flex items-center gap-1 text-xs font-medium text-neutral-950 underline underline-offset-4">
      Reassign <ChevronDown size={13} className={expanded ? 'rotate-180' : ''} aria-hidden="true" />
    </button>}
    {taskId && expanded && <form id={reassignPanel} className="space-y-2 rounded-md border border-neutral-200 bg-neutral-100 p-2"
      onSubmit={event => { event.preventDefault(); void reassign(); }}>
      <label className="block text-xs font-medium text-neutral-700">Employee
        <select className={selectClass} value={destination} disabled={Boolean(busy || transferPending || directory.isPending)}
          onChange={event => setDestination(event.target.value)} required>
          <option value="">{directory.isPending ? 'Loading employees…' : 'Choose an employee'}</option>
          {directory.data?.map(([id, employee]) => <option key={id} value={id}>{employee.name}</option>)}
        </select>
      </label>
      {directory.isError && <p role="alert" className="text-xs text-red-700">Could not load employees.</p>}
      {directory.data?.length === 0 && <p className="text-xs text-neutral-600">No other enrolled employees are available.</p>}
      <div className="grid grid-cols-2 gap-2">
        <label className="min-w-0 text-xs font-medium text-neutral-700">Model
          <input className={selectClass} value={model} maxLength={120} placeholder="Default model"
            disabled={Boolean(busy || transferPending)} onChange={event => setModel(event.target.value)} />
        </label>
        <label className="min-w-0 text-xs font-medium text-neutral-700">Effort
          <select className={selectClass} value={effort} disabled={Boolean(busy || transferPending)} onChange={event => setEffort(event.target.value as typeof effort)}>
            <option value="">Default effort</option><option value="low">Low</option><option value="medium">Medium</option>
            <option value="high">High</option><option value="xhigh">Extra high</option>
          </select>
        </label>
      </div>
      <button type="submit" disabled={Boolean(busy || !destination || confirmTerminate)} className={primaryApprovalActionClass}>
        {busy === 'reassign' ? 'Checking transfer…' : transferPending ? 'Check status' : 'Reassign task'}
      </button>
    </form>}
    {notice && <p role="status" className="text-xs text-neutral-600">{notice}</p>}
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
  </section>;
}
