import { useId, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { RuntimeAPI } from '../api/runtime-api';
import { executeTool } from '../hooks/useToolsAPI';
import { p1_todoTools } from '../generated/tool-client';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { OversightOpenScreen } from './OversightOpenScreen';
import { playHaptic } from '../utils/haptics';
import { primaryApprovalActionClass, secondaryApprovalActionClass } from './approvalActionStyles';
import type { OpenTodoChat } from './approvalOversightModel';

const selectClass = 'mt-1 block min-h-9 w-full rounded-md border border-neutral-300 bg-white px-2 text-sm text-neutral-950';

async function readLatestEmployeeReply({ deviceId, employeeId, sessionId }: OpenTodoChat, signal: AbortSignal) {
  const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
  const messageLimit = 40;
  let messageOffset = 0;
  let messageCursor: string | undefined;
  while (true) {
    const result = await client.getChat(sessionId, employeeId, {
      compactHistory: true, includeToolExecutions: false, messageLimit, messageOffset, messageCursor,
    }, deviceId, { signal, silentReconnect: true, revalidateAuthorization: true });
    const conversation = result.conversation;
    if (result.success === false || conversation?.id !== sessionId || conversation.employeeId !== employeeId ||
      (conversation.sessionContext?.deviceId && conversation.sessionContext.deviceId !== deviceId)) {
      throw new Error('Could not load the employee reply.');
    }
    for (let index = conversation.messages.length - 1; index >= 0; index -= 1) {
      const message = conversation.messages[index];
      if (message.role !== 'assistant' || message.hidden ||
        (message.messageType !== 'message' && (message.messageType || message.finalized !== true))) continue;
      const reply = message.content.trim();
      if (reply) return reply;
    }
    const context = conversation.sessionContext;
    const nextOffset = context?.nextMessageOffset ?? messageOffset + conversation.messages.length;
    if (!context?.hasOlderMessages || nextOffset <= messageOffset) return null;
    messageOffset = nextOffset;
    messageCursor = context.nextMessageCursor ?? undefined;
  }
}

const continueMessage = (open: string[]) => [
  'Continue with your remaining to-dos' + (open.length ? ':' : '.'),
  ...open.slice(0, 8).map(item => `- ${item}`),
  '',
  'Work through them now. If something blocks you, ask me with request_user_input (or request an approval) instead of ending your turn, and mark each to-do done with proof once it is verified.',
].join('\n');

export function OversightStuckEmployee({ row, onResolved, onOpenScreen }: {
  row: OpenTodoChat;
  onResolved: () => void;
  onOpenScreen?: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<'send' | 'continue' | 'cancel' | 'reassign' | null>(null);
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
  // The computer sends the latest reply and open to-dos with its inventory; read
  // them only when it did not.
  const projectedOpen = useMemo(() => Array.isArray(row.openTodos) ? normalizeTodos(row.openTodos)
    .filter(item => (!item.type || item.type === 'todo') && item.status !== 'completed' && item.status !== 'cancelled')
    : undefined, [row.openTodos]);
  const latestReply = useQuery({
    queryKey: ['stuck-employee-reply', deviceId, employeeId, sessionId],
    enabled: row.lastReply === undefined,
    queryFn: ({ signal }) => readLatestEmployeeReply(row, signal),
    gcTime: 0,
    retry: false,
  });
  const todos = useQuery({
    queryKey: ['stuck-employee-todos', deviceId, employeeId, sessionId],
    enabled: !projectedOpen, retry: false, staleTime: 15_000,
    queryFn: async () => {
      const result = await p1_todoTools.todo({ action: 'view' }, 'Load open to-dos for a stuck employee', {
        deviceId, employeeId, sessionId, source: 'user', userInitiated: true, persistExecution: false,
      });
      const data = result.success && result.data ? result.data as { todos?: unknown; items?: unknown } : null;
      const raw = Array.isArray(data?.todos) ? data.todos : data?.items;
      if (!Array.isArray(raw)) throw new Error('To-dos could not be loaded.');
      return normalizeTodos(raw).filter(item => (!item.type || item.type === 'todo') &&
        item.status !== 'completed' && item.status !== 'cancelled');
    },
  });
  const openTodos = todos.data ?? projectedOpen ?? [];
  const replyText = latestReply.data ?? (row.lastReply ? row.lastReply : null);
  const directory = useQuery({
    // The destinations depend on the computer and the stuck employee, not on the
    // chat, so every stuck chat of that employee shares one read.
    queryKey: ['stuck-employee-destinations', deviceId, employeeId],
    enabled: expanded, retry: false, staleTime: 5 * 60_000,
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

  const continueWork = () => runAction('continue', async () => {
    if (transferPending) return;
    const text = continueMessage(openTodos.map(item => item.content.trim()).filter(Boolean));
    if (request.current?.text !== text) request.current = { text, id: crypto.randomUUID() };
    const submission = request.current;
    const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
    const result = await client.sendMessage(text, employeeId, sessionId, { deviceId, clientMessageId: submission.id });
    if (!result.success || result.sessionId !== sessionId) throw new Error('The employee could not be restarted.');
    request.current = null;
    playHaptic('success');
    setNotice('The employee is continuing.');
    onResolved();
  });

  const cancelTask = () => runAction('cancel', async () => {
    if (!taskId || transferPending) return;
    const result = await executeTool({ toolName: 'p1_task', args: {
      action: 'cancel', taskId, complete_session_id: sessionId,
    }, ...scope, x_aglit_ai_tool_reason: 'Cancel the original task', x_aglit_ai_risk_score: 80,
      x_aglit_ai_approval_request: 'Complete this task and cancel its remaining to-dos?' });
    if (!result.success || result.data?.taskId !== taskId) throw new Error(result.error || 'Task cancellation could not be confirmed.');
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
    <h3 className="text-sm font-semibold text-neutral-950">
      Stopped with {row.openTodoCount} unfinished {row.openTodoCount === 1 ? 'to-do' : 'to-dos'}
    </h3>
    <p className="text-xs text-neutral-600">
      The employee ended its turn without finishing, asking a question or requesting approval.
      {!row.ticketId && taskId && <span className="ml-1 break-all font-medium">{taskId}</span>}
    </p>
    {openTodos.length > 0 && <ul className="space-y-1 rounded-lg border border-neutral-200 bg-white p-2" aria-label="Unfinished to-dos">
      {openTodos.slice(0, 5).map(item => <li key={item.id} className="flex items-start gap-2 text-xs text-neutral-800">
        <span aria-hidden="true" className={`mt-1 size-2 shrink-0 rounded-full ${item.status === 'in_progress' ? 'bg-amber-500' : 'border border-neutral-400'}`} />
        <span className="min-w-0 break-words">{item.content}</span>
        {item.status === 'in_progress' && <span className="ml-auto shrink-0 text-[10px] font-medium text-amber-700">in progress</span>}
      </li>)}
      {Math.max(openTodos.length, row.openTodoCount) > 5 && <li className="text-[11px] text-neutral-500">+{Math.max(openTodos.length, row.openTodoCount) - 5} more</li>}
    </ul>}
    <div className="grid grid-cols-2 gap-2">
      <button type="button" disabled={Boolean(busy || transferPending)} onClick={() => void continueWork()}
        className={`min-w-0 ${primaryApprovalActionClass}`}>
        {busy === 'continue' ? 'Restarting…' : 'Continue'}
      </button>
      <OversightOpenScreen row={row} onOpen={onOpenScreen} className="min-w-0" />
    </div>
    {!latestReply.isError && replyText && <div className="min-w-0 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
      <p className="mb-1 text-xs font-medium text-neutral-600">Latest employee reply</p>
      <p className="line-clamp-5 whitespace-pre-wrap break-words text-sm text-neutral-950">{replyText}</p>
    </div>}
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
      <div className={`grid gap-2 ${taskId ? 'grid-cols-2' : 'grid-cols-1'}`}>
        <button type="submit" disabled={Boolean(busy || transferPending || !draft.trim())} className={`min-w-0 ${secondaryApprovalActionClass}`}>
          {busy === 'send' ? 'Sending…' : 'Send clarification'}
        </button>
        {taskId && <button type="button" disabled={Boolean(busy || transferPending)} onClick={() => void cancelTask()}
          className={`min-w-0 ${secondaryApprovalActionClass}`}>
          {busy === 'cancel' ? 'Cancelling…' : 'Cancel Task'}
        </button>}
      </div>
    </form>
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
      <button type="submit" disabled={Boolean(busy || !destination)} className={primaryApprovalActionClass}>
        {busy === 'reassign' ? 'Checking transfer…' : transferPending ? 'Check status' : 'Reassign task'}
      </button>
    </form>}
    {notice && <p role="status" className="text-xs text-neutral-600">{notice}</p>}
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
  </section>;
}
