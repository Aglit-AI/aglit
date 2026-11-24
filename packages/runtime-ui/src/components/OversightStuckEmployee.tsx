import { useId, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Hand } from 'lucide-react';
import { RuntimeAPI } from '../api/runtime-api';
import { executeTool } from '../hooks/useToolsAPI';
import { p1_todoTools } from '../generated/tool-client';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { OversightOpenScreen } from './OversightOpenScreen';
import { playHaptic } from '../utils/haptics';
import { primaryApprovalActionClass, secondaryApprovalActionClass } from './approvalActionStyles';
import type { OpenTodoChat } from './approvalOversightModel';
import { glassButtonClass, glassPrimaryClass } from './glass/LiquidGlass';
import { ChatScreenStage, GlassComposer, readChatActivity, type StageChrome } from './notifications/ChatScreenStage';

const selectClass = 'mt-1 block min-h-9 w-full rounded-md border border-neutral-300 bg-white px-2 text-sm text-neutral-950';
const bigAction = '!min-h-11 !text-sm';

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

/** The last sentence or two of what the employee said before it stopped. */
const lastWords = (reply: string) => {
  const text = reply.replace(/\s+/g, ' ').trim();
  return text.length > 220 ? `…${text.slice(-220).replace(/^\S*\s/, '')}` : text;
};

/**
 * An employee that ended its turn with to-dos open. One tap continues it or opens
 * its screen to take over; a typed line tells it what to do. Before acting, the
 * chat is checked again so a teammate who already got it going is not doubled.
 */
export function OversightStuckEmployee({ row, chrome = {}, onResolved, onOpenScreen, onSend }: {
  row: OpenTodoChat;
  chrome?: StageChrome;
  onResolved: () => void;
  onOpenScreen?: () => void;
  /** Sends behind the next card instead of waiting here. */
  onSend?: (task: () => Promise<void>) => void;
}) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<'send' | 'continue' | 'cancel' | 'reassign' | null>(null);
  const [more, setMore] = useState(false);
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
  // The chat's activity when this card was shown: if it moves, someone else acted.
  const baseline = useQuery({
    queryKey: ['stuck-employee-activity', deviceId, employeeId, sessionId],
    queryFn: ({ signal }) => readChatActivity(scope, signal),
    gcTime: 0, staleTime: Infinity, retry: false,
  });
  const openTodos = todos.data ?? projectedOpen ?? [];
  const replyText = latestReply.data ?? (row.lastReply ? row.lastReply : null);
  const next = openTodos.find(item => item.status === 'in_progress') ?? openTodos[0];
  const left = Math.max(openTodos.length, row.openTodoCount);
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

  /** False when a teammate already moved this chat on since the card was shown. */
  const stillStuck = async () => {
    if (!baseline.isSuccess) return true;
    const current = await readChatActivity(scope).catch(() => baseline.data);
    if (current === baseline.data) return true;
    setNotice('Someone else already got this employee going again.');
    onResolved();
    return false;
  };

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

  /** Sends a message to the chat behind the next card; Continue skips it if a teammate already moved the chat. */
  const sendBehind = (text: string, onlyIfStill: boolean) => {
    if (!onSend || transferPending) return false;
    const id = crypto.randomUUID();
    const seen = baseline.isSuccess ? baseline.data : undefined;
    playHaptic('success');
    onSend(async () => {
      if (onlyIfStill && seen !== undefined && (await readChatActivity(scope).catch(() => seen)) !== seen) return;
      const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
      const result = await client.sendMessage(text, employeeId, sessionId, { deviceId, clientMessageId: id });
      if (!result.success || result.sessionId !== sessionId) throw new Error('The message could not be confirmed.');
    });
    return true;
  };

  // A typed instruction is the person's own words, so it is sent even when a
  // teammate also nudged the employee.
  const send = () => {
    if (draft.trim() && sendBehind(draft.trim(), false)) return;
    return sendNow();
  };
  const sendNow = () => runAction('send', async () => {
    const text = draft.trim();
    if (!text || transferPending) return;
    if (request.current?.text !== text) request.current = { text, id: crypto.randomUUID() };
    const submission = request.current;
    const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
    const result = await client.sendMessage(text, employeeId, sessionId, { deviceId, clientMessageId: submission.id });
    if (!result.success || result.sessionId !== sessionId) throw new Error('The message could not be confirmed.');
    setDraft('');
    request.current = null;
    playHaptic('success');
    setNotice('Sent. The employee is continuing.');
    onResolved();
  });

  const continueWork = () => {
    if (sendBehind(continueMessage(openTodos.map(item => item.content.trim()).filter(Boolean)), true)) return;
    return continueNow();
  };
  const continueNow = () => runAction('continue', async () => {
    if (transferPending || !(await stillStuck())) return;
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
    if (!taskId || transferPending || !(await stillStuck())) return;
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

  const locked = Boolean(busy || transferPending);
  const card = <>
    {chrome.header}
    <p className="break-words text-sm leading-snug text-[var(--aglit-color-text)]">
      {replyText && !latestReply.isError
        ? <>Said <span className="font-medium">“{lastWords(replyText)}”</span> and stopped.</>
        : <>Stopped with {row.openTodoCount} unfinished {row.openTodoCount === 1 ? 'to-do' : 'to-dos'}.</>}
    </p>
    {next && <p className="break-words text-xs text-[var(--aglit-color-secondary)]">
      Next to-do: <span className="font-medium text-[var(--aglit-color-text)]">{next.content}</span> · {left} left
    </p>}
    <div className="grid grid-cols-2 gap-2">
      <OversightOpenScreen row={row} onOpen={onOpenScreen} label="Take over" className={`min-w-0 ${bigAction}`} />
      <button type="button" disabled={locked} onClick={() => void continueWork()}
        className={`${glassButtonClass} ${glassPrimaryClass}`}>
        {busy === 'continue' ? 'Checking…' : 'Continue'}
      </button>
    </div>
    <GlassComposer value={draft} onChange={setDraft} onSubmit={() => void send()} disabled={locked}
      busy={busy === 'send'} placeholder="Or tell it what to do…" label="Tell the employee what to do" />
    {notice && <p role="status" className="text-xs font-medium text-[var(--aglit-color-secondary)]">{notice}</p>}
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
    <button type="button" aria-expanded={more} onClick={() => setMore(value => !value)}
      className="mx-auto flex items-center gap-1 text-xs font-medium text-[var(--aglit-color-secondary)] underline-offset-4 hover:underline">
      {more ? 'Less' : 'All to-dos, cancel or reassign'} <ChevronDown size={12} className={more ? 'rotate-180' : ''} aria-hidden="true" />
    </button>
    {more && <div className="space-y-2">
      {openTodos.length > 0 && <ul className="space-y-1 rounded-xl border border-neutral-200 bg-white/70 p-2" aria-label="Unfinished to-dos">
        {openTodos.slice(0, 8).map(item => <li key={item.id} className="flex items-start gap-2 text-xs text-neutral-800">
          <span aria-hidden="true" className={`mt-1 size-2 shrink-0 rounded-full ${item.status === 'in_progress' ? 'bg-amber-500' : 'border border-neutral-400'}`} />
          <span className="min-w-0 break-words">{item.content}</span>
        </li>)}
        {left > 8 && <li className="text-[11px] text-neutral-500">+{left - 8} more</li>}
      </ul>}
      {taskId && <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={locked} onClick={() => void cancelTask()} className={`min-w-0 ${secondaryApprovalActionClass}`}>
          {busy === 'cancel' ? 'Cancelling…' : 'Cancel task'}
        </button>
        <button type="button" aria-expanded={expanded} aria-controls={reassignPanel} disabled={Boolean(busy)}
          onClick={() => setExpanded(value => !value)} className={`min-w-0 ${secondaryApprovalActionClass}`}>
          <Hand size={13} className="mr-1 inline -translate-y-px" aria-hidden="true" />Reassign
        </button>
      </div>}
      {taskId && expanded && <form id={reassignPanel} className="space-y-2 rounded-xl border border-neutral-200 bg-white/70 p-2"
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
    </div>}
  </>;

  return <ChatScreenStage scope={scope} top={chrome.top} notice={chrome.notice}
    card={card} />;
}
