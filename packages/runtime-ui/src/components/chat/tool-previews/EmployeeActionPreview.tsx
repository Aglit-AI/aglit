import { MessageCircle, Users } from 'lucide-react';
import { EmployeeCapacityPreview } from './EmployeeCapacityPreview';
import { readLatestChatMessage } from './ChatResultPreview';
import { TaskActivityCard } from '../shared/TaskActivityCard';
import { resolveToolPreviewNavigation } from '../shared/ToolPreviewDestination';
import { readableToolMessage, readableToolSummary } from './readable-tool-summary';

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordValue)
    : null;
const text = (value: unknown): string | null =>
  typeof value === 'string' ? readableToolMessage(value) || null : null;
const records = (value: unknown): RecordValue[] =>
  Array.isArray(value) ? value.map(record).filter((item): item is RecordValue => !!item) : [];
const shortText = (value: unknown): string | null => {
  const valueText = text(value);
  return valueText && valueText.length > 280 ? `${valueText.slice(0, 280)}…` : valueText;
};

/** Decode live MCP and persisted employee results without exposing routing metadata. */
export function readEmployeeActionResult(value: unknown, depth = 0): RecordValue | null {
  if (depth > 8) return null;
  if (typeof value === 'string') {
    try {
      const payload = value
        .replace(/\s*\[Tool Execution ID: [^\]]+\]/gu, '')
        .trim()
        .replace(/^Tool execution successful:\s*/u, '');
      return readEmployeeActionResult(JSON.parse(payload), depth + 1);
    } catch {
      return null;
    }
  }
  const data = record(value);
  if (!data) return null;
  const meta = record(data._meta);
  const reference = record(data.employeeTask) ?? record(meta?.employeeTask);
  const employee = record(reference?.employee);
  for (const candidate of [employee?.result, data.structuredContent, meta?.result, data.result, data.text]) {
    const decoded = readEmployeeActionResult(candidate, depth + 1);
    if (decoded) return decoded;
  }
  for (const block of records(data.content)) {
    if (block.type !== 'text') continue;
    const decoded = readEmployeeActionResult(block.text, depth + 1);
    if (decoded) return decoded;
  }
  if (
    typeof data.action === 'string' ||
    typeof data.success === 'boolean' ||
    ['task', 'run', 'tasks', 'runs', 'approvals', 'pending_approvals', 'capacity',
      'employees', 'teammates', 'agents', 'summaries', 'matches', 'conversation'].some(key => key in data)
  )
    return data;
  return null;
}

const taskTitle = (task: RecordValue): string =>
  [text(task.ticket_id) ?? text(task.ticketId), text(task.name) ?? text(task.title)].filter(Boolean).join(': ') ||
  'Task details';

function taskSummary(task: RecordValue): string {
  const detail = record(task.task_details);
  const execution = record(task.latestRunExecution) ?? record(detail?.latestRunExecution);
  const parts = [
    text(task.employee_name) ? `Owner: ${text(task.employee_name)}` : null,
    `Task: ${text(task.status) ?? text(detail?.status) ?? 'unknown'}`,
    `Run: ${text(execution?.state) ?? text(task.run_state) ?? 'unknown'}`,
    text(task.device_name) ?? text(record(task.device)?.displayName),
    text(task.priority) ?? text(detail?.priority),
  ].filter(Boolean);
  const reason = shortText(execution?.reason ?? task.run_reason ?? task.attentionReason);
  return [...parts, reason].filter(Boolean).join(' · ');
}

/** The same audited load text is used by the timeline and notification capture. */
export function readEmployeeLoadSummary(value: unknown): string | null {
  const data = readEmployeeActionResult(value);
  const capacity = record(data?.capacity) ?? (data?.status === 'available' ? data : null);
  if (!capacity) return null;
  const device = record(capacity.device);
  const known = capacity.status === 'available' && capacity.incomplete !== true;
  const count = (value: unknown) =>
    known && typeof value === 'number' && Number.isInteger(value) && value >= 0
      ? value : 'unknown';
  const percent = (value: unknown) =>
    known && typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
      ? `${Math.round(value)}%` : 'unknown';
  return `${count(capacity.active_count)} running · ${count(capacity.queued_count)} queued · CPU ${percent(device?.cpu_percent)} · memory ${percent(device?.memory_percent)}`;
}

export function EmployeeActionPreview({
  args,
  result,
  metadata,
  isError,
  response,
}: {
  args: RecordValue;
  result?: unknown;
  metadata?: unknown;
  isError?: boolean;
  response: boolean;
}) {
  const employeeResult = record(record(record(metadata)?.employeeTask)?.employee)?.result;
  const data =
    readEmployeeActionResult(employeeResult) ??
    readEmployeeActionResult(result) ??
    readEmployeeActionResult(metadata);
  const failed = isError || data?.success === false;
  const rows: Array<{ title: string; detail?: string | null; chat?: boolean; navigation?: unknown }> = [];
  const action = text(args.action) ?? text(data?.action);
  if (!response) {
    const scope = [
      text(args.name),
      text(args.search),
      text(args.status) ? `Status: ${text(args.status)}` : null,
      args.view === 'current_work' ? 'Current employee work' : null,
      shortText(args.message) ?? shortText(args.reason),
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <p className="min-w-0 break-words text-[10px] leading-[14px]">
        {scope ||
          (args.read_task === true || action === 'get'
            ? 'Read employee task details'
            : action === 'get_run'
              ? 'Read employee run status'
              : action === 'computer_load'
                ? 'Read employee workload and device load'
                : action === 'list_tasks'
                  ? 'Find employee tasks'
                  : action === 'list_runs'
                    ? 'Read employee runs'
                    : action === 'list_pending_approvals'
                      ? 'Read pending employee approvals'
                      : 'Employee task operation')}
      </p>
    );
  }
  if (failed)
    return (
      <p role="alert" className="break-words text-[10px] text-destructive">
        {readableToolSummary(data?.summary) ?? readableToolSummary(result) ?? readableToolSummary(data) ??
          readableToolSummary(record(metadata)?.error) ??
          'Aglit could not confirm the employee request. Check the destination before trying again.'}
      </p>
    );

  for (const task of records(data?.tasks).slice(0, 8)) {
    const detail = record(task.task_details);
    rows.push({
      title: taskTitle(detail ? { ...task, ...detail } : task),
      detail: taskSummary(task),
      navigation: resolveToolPreviewNavigation(task.navigation ?? detail?.navigation),
    });
  }
  const chats = [...records(data?.summaries), ...records(data?.matches), ...records([data?.conversation])];
  for (const chat of chats.slice(0, 8)) {
    rows.push({
      title: text(chat.title) ?? 'Codex chat',
      detail: [text(chat.executionStatus), readLatestChatMessage(chat)].filter(Boolean).join(' · '),
      chat: true,
    });
  }
  const people = [...records([data?.self]), ...records(data?.employees), ...records(data?.teammates), ...records(data?.agents)];
  for (const person of people.filter(person => !record(person.capacity)).slice(0, 8)) {
    const name = text(person.name) ?? text(person.employee_name) ?? text(person.displayName);
    if (name) {
      const devices = records(person.devices ?? person.registered_devices);
      rows.push({
        title: name,
        detail: devices.map(device =>
          [text(device.displayName), text(device.availability)].filter(Boolean).join(' · ')
        ).filter(Boolean).join(' / ') || shortText(person.description),
      });
    }
  }
  const task = record(data?.task);
  if (task) rows.push({ title: taskTitle(task), detail: taskSummary(task) });
  const runs = [...records(data?.runs), ...records([data?.run])].slice(0, 8);
  for (const run of runs)
    rows.push({
      title: text(run.state) ?? text(run.status) ?? 'Run status unavailable',
      detail: shortText(run.waitReason ?? run.wait_reason ?? run.reason),
    });
  const approvals = records(data?.approvals ?? data?.pending_approvals).slice(0, 8);
  for (const approval of approvals)
    rows.push({
      title: text(approval.display_name) ?? text(approval.displayName) ?? 'Pending tool approval',
      detail: shortText(approval.toolReason ?? approval.reason),
    });
  const capacities: RecordValue[] = [
    ...people.filter(person => !!record(person.capacity)),
    ...(record(data?.capacity)
      ? [{ name: record(data?.employee)?.name ?? data?.employee_name, capacity: data?.capacity }]
      : []),
    ...(data?.status === 'available' && record(data?.device) ? [{ capacity: data }] : []),
  ];
  const summary = chats.length ? null : readableToolSummary(data) ?? readableToolSummary(result);
  const paged = data?.has_more === true || data?.hasMore === true ||
    !!text(data?.next_cursor) || !!text(data?.nextCursor);
  const partial = data?.partial === true;
  const chatResultsIncomplete = data?.paginationConsistent === false || records(data?.incomplete).length > 0;
  const empty = Array.isArray(data?.tasks)
    ? 'No matching employee tasks.'
    : Array.isArray(data?.summaries) || Array.isArray(data?.matches)
      ? 'No matching employee chats.'
      : Array.isArray(data?.runs)
      ? 'No employee runs reported.'
      : Array.isArray(data?.approvals ?? data?.pending_approvals)
        ? 'No pending approvals.'
        : null;
  return (
    <section aria-label="Employee result" className="min-w-0 space-y-1 text-[10px] leading-[14px]">
      {action === 'list_tasks' ? (
        <div className="min-w-0 break-words tool-preview-secondary">
          {text(args.search) ? <p>Search: “{text(args.search)}”</p> : null}
          <p>Showing {Math.min(records(data?.tasks).length, 8)} of {records(data?.tasks).length} returned tasks{typeof data?.total === 'number' ? ` (${data.total} matching)` : ''}.</p>
        </div>
      ) : null}
      {capacities.slice(0, 8).map((employee, index) => (
        <article key={`capacity-${index}`} className="min-w-0 rounded-lg border tool-preview-border tool-preview-surface px-2 py-1.5 tool-preview-text">
          <h4 className="mb-0.5 break-words text-[11px] font-semibold">
            {text(employee.name) ?? text(employee.employee_name) ?? 'Computer resources'}
          </h4>
          <EmployeeCapacityPreview capacity={employee.capacity} />
        </article>
      ))}
      {rows.map((row, index) => (
        <TaskActivityCard key={index} icon={row.chat ? MessageCircle : Users} navigation={row.navigation ?? null}>
          <p className="break-words text-[11px] font-semibold tool-preview-text">{row.title}</p>
          {row.detail ? <p className="mt-1 break-words tool-preview-secondary">{row.detail}</p> : null}
        </TaskActivityCard>
      ))}
      {summary ? <p className="break-words tool-preview-secondary">{summary}</p> : null}
      {!rows.length && !capacities.length && !summary ? (
        <p className="tool-preview-secondary">
          {empty ??
            (data?.success === true
              ? 'Employee operation completed.'
              : 'Employee result details unavailable.')}
        </p>
      ) : null}
      {[...records(data?.unavailable_devices), ...records(data?.unavailable_owners)].slice(0, 8).map((device, index) => (
        <TaskActivityCard key={`unavailable-${index}`} icon={Users} navigation={null}>
          <p className="break-words text-[11px] font-semibold">
            {text(device.device_name) ?? 'Computer unavailable'}
          </p>
          <p className="mt-1 tool-preview-secondary">Connection unavailable. Some results could not be retrieved.</p>
        </TaskActivityCard>
      ))}
      {partial && !chatResultsIncomplete ? (
        <p className="tool-preview-secondary">Partial results; some employees are unavailable.</p>
      ) : null}
      {chatResultsIncomplete ? (
        <p className="tool-preview-secondary">Some employee chat results could not be verified.</p>
      ) : null}
      {paged ? <p className="tool-preview-secondary">More results are available on the next page.</p> : null}
      {chats.length > 8 || people.length > 8 ||
      records(data?.tasks).length > 8 ||
      records(data?.runs).length > 8 ||
      records(data?.approvals ?? data?.pending_approvals).length > 8 ? (
        <p className="tool-preview-secondary">More results are available in Response.</p>
      ) : null}
    </section>
  );
}
