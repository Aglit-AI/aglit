import { useMemo, useState } from 'react';
import type { P1EmployeeFleetHealthOutput } from '@aglit-ai/types';
import { FleetScoreboard, scoreRows, type ScoreColumn } from './FleetScoreboard';

type Device = P1EmployeeFleetHealthOutput['devices'][number];
type Group = NonNullable<Device['model_benchmarks']>[number];
type Counter = Exclude<keyof Group, 'model' | 'effort' | 'cost_usd' | 'cost_partial'>;

// A group needs this many chats before it is compared with the others.
const MIN_SESSIONS = 10;

type Metric = {
  id: string; label: string; hint: string;
  // Higher is better (1), lower is better (-1); undefined is not ranked.
  better?: 1 | -1;
  value(group: Group): number | undefined;
  format(value: number): string;
  detail?(group: Group): string;
};

const ratio = (top: number, bottom: number) => bottom > 0 ? top / bottom : undefined;
const pct = (value: number) => `${Math.round(value * 100)}%`;
const per = (value: number) => value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString();
const tokens = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(Math.round(value));
const minutes = (ms: number) => ms >= 360_000_000 ? `${Math.round(ms / 3_600_000).toLocaleString()} h` : ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)} h` : ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : `${Math.round(ms / 1000)} s`;
const effortLabel = (effort: string) => effort === 'default' ? 'Provider default' : effort.replace(/^\w/, letter => letter.toUpperCase());

const METRICS: Metric[] = [
  { id: 'done', label: 'Tasks completed', hint: 'Linked tasks completed (not cancelled) out of tasks worked.', better: 1,
    value: g => ratio(g.tasks_completed, g.tasks), format: pct, detail: g => `${g.tasks_completed} of ${g.tasks}` },
  { id: 'rating', label: 'Satisfaction', hint: 'Thumbs up out of rated reviews.', better: 1,
    value: g => ratio(g.rated_good, g.rated_good + g.rated_bad), format: pct, detail: g => `${g.rated_good} 👍 · ${g.rated_bad} 👎` },
  { id: 'input', label: 'Questions per chat', hint: 'Times the model stopped to ask a person for input.', better: -1,
    value: g => ratio(g.questions, g.sessions), format: per, detail: g => `${g.questions} questions` },
  { id: 'approvals', label: 'Approvals per chat', hint: 'Tool approvals the model asked a person for.', better: -1,
    value: g => ratio(g.approvals_requested, g.sessions), format: per,
    detail: g => `${g.approvals_rejected} rejected of ${g.approvals_requested}` },
  { id: 'touches', label: 'Human touches per task done', hint: 'Questions plus approvals for each completed task.', better: -1,
    value: g => ratio(g.questions + g.approvals_requested, g.tasks_completed), format: per },
  { id: 'stops', label: 'Quit with open todos', hint: 'Ordinary turns (not system errors) the model ended while todos were still open, per 100 turns.', better: -1,
    value: g => ratio(g.model_stops * 100, g.turns), format: per, detail: g => `${g.model_stops} of ${g.turns} turns` },
  { id: 'gaveup', label: 'Todos given up', hint: 'Todos cancelled as not possible, an error or other; dropping a todo that is no longer needed does not count.', better: -1,
    value: g => ratio(g.todos_cancelled, g.todos), format: pct, detail: g => `${g.todos_cancelled} of ${g.todos} · ${g.todos_reopened} reopened` },
  { id: 'userstop', label: 'Stopped by a person', hint: 'Turns a person stopped while the model was working, per 100 turns.', better: -1,
    value: g => ratio(g.user_stops * 100, g.turns), format: per },
  { id: 'work', label: 'Working time per turn', hint: 'Turn time minus time waiting on a person. Counted from this update onward.', better: -1,
    value: g => ratio(g.working_ms, g.timed_turns), format: minutes, detail: g => `${minutes(g.working_ms)} over ${g.timed_turns} turns` },
  { id: 'worktotal', label: 'Total working time', hint: 'All model working time in the window, excluding waits on a person.',
    value: g => g.timed_turns ? g.working_ms : undefined, format: minutes,
    detail: g => `${minutes(g.waiting_ms)} waiting on people` },
  { id: 'throughput', label: 'Tasks done per work hour', hint: 'Completed tasks per hour of model working time.', better: 1,
    value: g => g.working_ms >= 600_000 ? ratio(g.tasks_completed, g.working_ms / 3_600_000) : undefined, format: per },
  { id: 'in', label: 'Input tokens per chat', hint: 'All input tokens, including cached.', better: -1,
    value: g => ratio(g.input_tokens, g.sessions), format: tokens,
    detail: g => g.input_tokens ? `${pct(g.cached_input_tokens / g.input_tokens)} cached` : '' },
  { id: 'out', label: 'Output tokens per chat', hint: 'Model output tokens, including reasoning.', better: -1,
    value: g => ratio(g.output_tokens, g.sessions), format: tokens },
  { id: 'toolsper', label: 'Tool calls per chat', hint: 'Tool calls the model made per chat; open a card\'s tool list for the mix.',
    value: g => ratio(g.tool_calls, g.sessions), format: per },
  { id: 'tools', label: 'Tool calls failed', hint: 'Failed tool calls out of all tool calls.', better: -1,
    value: g => ratio(g.tool_failures, g.tool_calls), format: pct, detail: g => `${g.tool_calls.toLocaleString()} calls` },
  { id: 'system', label: 'System failures', hint: 'Failed turns per 100 turns, and chats with a failed, recovered or restarted run. Not the model\'s fault.',
    value: g => ratio(g.failed_turns * 100, g.turns), format: per, detail: g => `${g.stuck_sessions} chats interrupted` },
  { id: 'cost', label: 'Cost per task done', hint: 'Estimated model spend for each completed task; only priced models count.', better: -1,
    value: g => g.cost_usd !== undefined && !g.cost_partial ? ratio(g.cost_usd, g.tasks_completed) : undefined,
    format: value => `$${value.toFixed(2)}` },
];

type Dimension = 'model_effort' | 'model' | 'effort' | 'employee' | 'computer';
const DIMENSIONS: Array<{ id: Dimension; label: string }> = [
  { id: 'model_effort', label: 'Model + effort' }, { id: 'model', label: 'Model' }, { id: 'effort', label: 'Effort' },
  { id: 'employee', label: 'Employee' }, { id: 'computer', label: 'Computer' },
];
type Row = Group & { title: string; subtitle?: string };
type ToolCount = NonNullable<Group['tools']>[number];

// Adds tool + action counts from one more computer or employee into a group's list.
function addTools(into: ToolCount[], from: ToolCount[] = []) {
  for (const call of from) {
    const same = into.find(item => item.tool === call.tool && item.action === call.action);
    if (same) { same.calls += call.calls; same.failures += call.failures; }
    else into.push({ ...call });
  }
}
const toolLabel = (call: ToolCount) => `${call.tool.replace(/^p1_/, '')}${call.action ? ` · ${call.action}` : ''}`;

function ToolBreakdown({ group }: { group: Row }) {
  const tools = [...group.tools ?? []].sort((left, right) => right.calls - left.calls);
  const total = tools.reduce((sum, call) => sum + call.calls, 0);
  if (!total) return null;
  return <details className="mt-2 text-sm">
    <summary className="cursor-pointer text-neutral-700 dark:text-neutral-300">
      Tools and actions <span className="text-neutral-500 dark:text-neutral-400">· {(total / Math.max(group.sessions, 1)).toFixed(0)} per chat</span>
    </summary>
    <ul className="mt-1.5 grid gap-x-4 gap-y-1 sm:grid-cols-2">
      {tools.slice(0, 20).map(call => <li key={`${call.tool}:${call.action ?? ''}`} className="flex min-w-0 items-baseline gap-2 tabular-nums">
        <span className="min-w-0 flex-1 truncate text-neutral-800 dark:text-neutral-200" title={`${call.tool}${call.action ? ` ${call.action}` : ''}`}>{toolLabel(call)}</span>
        <span className="text-neutral-900 dark:text-neutral-100">{call.calls.toLocaleString()}</span>
        <span className="w-10 text-right text-xs text-neutral-500 dark:text-neutral-400">{pct(call.calls / total)}</span>
        <span className={`w-14 text-right text-xs ${call.failures / call.calls > 0.1 ? 'text-amber-700 dark:text-amber-400' : 'text-neutral-500 dark:text-neutral-400'}`}
          title="Failed calls">{call.failures ? `${pct(call.failures / call.calls)} fail` : ''}</span>
      </li>)}
    </ul>
  </details>;
}

function rowLabel(row: Group, device: Device, by: Dimension): { key: string; title: string; subtitle?: string } {
  switch (by) {
    case 'model': return { key: row.model, title: row.model };
    case 'effort': return { key: row.effort, title: effortLabel(row.effort) };
    case 'employee': return { key: `${device.device_id}:${row.employee_id}`, title: row.employee_name, subtitle: device.name };
    case 'computer': return { key: device.device_id, title: device.name };
    default: return { key: `${row.model}\u0000${row.effort}`, title: row.model, subtitle: effortLabel(row.effort) };
  }
}

function combine(devices: Device[], by: Dimension, includeInterrupted: boolean): Row[] {
  const groups = new Map<string, Row>();
  for (const device of devices) for (const row of device.model_benchmarks ?? []) {
    if (row.interrupted && !includeInterrupted) continue;
    const label = rowLabel(row, device, by);
    const total = groups.get(label.key);
    if (!total) { const tools: ToolCount[] = []; addTools(tools, row.tools); groups.set(label.key, { ...row, ...label, tools }); continue; }
    addTools(total.tools ??= [], row.tools);
    for (const [field, value] of Object.entries(row) as Array<[keyof Group, unknown]>)
      if (typeof value === 'number' && field !== 'cost_usd') (total[field as Counter] as number) += value;
    if (row.cost_usd !== undefined) total.cost_usd = (total.cost_usd ?? 0) + row.cost_usd;
    total.cost_partial ||= row.cost_partial;
  }
  return [...groups.values()].sort((left, right) => right.sessions - left.sessions);
}

// The scoreboard's shaded columns: the metrics that say most about getting work done.
const BOARD: Array<{ id: string; short: string; mobile?: boolean }> = [
  { id: 'done', short: 'Done', mobile: true }, { id: 'rating', short: 'Liked' },
  { id: 'touches', short: 'Asks/task', mobile: true }, { id: 'stops', short: 'Quits', mobile: true },
  { id: 'gaveup', short: 'Gave up' }, { id: 'throughput', short: 'Done/h' }, { id: 'tools', short: 'Tool fails' },
];
const BOARD_COLUMNS: ScoreColumn<Row>[] = BOARD.map(column => {
  const metric = METRICS.find(candidate => candidate.id === column.id)!;
  return { ...column, label: metric.label, hint: metric.hint, better: metric.better ?? 1, value: metric.value, format: metric.format };
});

function Tile({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: 'warn' }) {
  return <div className="min-w-0 rounded-xl border border-neutral-200 bg-white px-3 py-2.5 dark:border-neutral-700 dark:bg-neutral-900">
    <div className="truncate text-xs font-medium text-neutral-600 dark:text-neutral-400">{label}</div>
    <div className={`truncate text-xl font-semibold tabular-nums ${tone === 'warn' ? 'text-amber-700 dark:text-amber-400' : 'text-neutral-900 dark:text-neutral-100'}`} title={value}>{value}</div>
    {detail && <div className="truncate text-xs text-neutral-500 dark:text-neutral-400" title={detail}>{detail}</div>}
  </div>;
}

/** Evaluation tab: the GSD index, summed across every computer that answered, broken down by a chosen dimension. */
export function FleetBenchmarks({ devices }: { devices: Device[] }) {
  const [showSmall, setShowSmall] = useState(false);
  const [by, setBy] = useState<Dimension>('model_effort');
  // System failures (CPU starvation, crashed runs, restarts) are the harness, not the model, so
  // model comparisons leave those chats out unless asked.
  const [includeInterrupted, setIncludeInterrupted] = useState(false);
  const groups = useMemo(() => combine(devices, by, includeInterrupted), [devices, by, includeInterrupted]);
  const totals = useMemo(() => {
    let chats = 0, interrupted = 0;
    for (const device of devices) for (const row of device.model_benchmarks ?? []) {
      chats += row.sessions;
      if (row.interrupted) interrupted += row.sessions;
    }
    return { chats, interrupted };
  }, [devices]);
  const compared = groups.filter(group => group.sessions >= MIN_SESSIONS);
  const shown = showSmall ? groups : compared;
  // Best value per metric among groups large enough to compare.
  const best = useMemo(() => new Map(METRICS.filter(metric => metric.better).map(metric => {
    const values = compared.map(group => metric.value(group)).filter((value): value is number => value !== undefined);
    return [metric.id, values.length > 1 ? (metric.better === 1 ? Math.max(...values) : Math.min(...values)) : undefined] as const;
  })), [compared]);
  const reporting = devices.filter(device => device.model_benchmarks).length;
  const scored = useMemo(() => scoreRows(shown, BOARD_COLUMNS, group => group.sessions >= MIN_SESSIONS), [shown]);
  const leader = scored[0]?.score !== undefined ? scored[0] : undefined;
  const filling = devices.filter(device => device.benchmark_history === 'running').map(device => device.name);
  const work = useMemo(() => {
    let working = 0, waiting = 0;
    for (const device of devices) for (const row of device.model_benchmarks ?? []) {
      if (row.interrupted && !includeInterrupted) continue;
      working += row.working_ms; waiting += row.waiting_ms;
    }
    return { working, waiting };
  }, [devices, includeInterrupted]);

  if (!totals.chats) return <p className="text-sm text-neutral-600 dark:text-neutral-400">
    No evaluation counters yet. Computers report them once they run this version.
  </p>;
  return <div className="min-w-0 space-y-3">
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <Tile label="Top score" value={leader ? leader.row.title : '–'}
        detail={leader ? `${leader.score} of 100${leader.row.subtitle ? ` · ${leader.row.subtitle}` : ''}` : `Needs ${MIN_SESSIONS}+ chats per group`} />
      <Tile label="Chats, past 7 days" value={totals.chats.toLocaleString()} detail={`${reporting} ${reporting === 1 ? 'computer' : 'computers'} reporting`} />
      <Tile label="Model working time" value={minutes(work.working)} detail={`+ ${minutes(work.waiting)} waiting on people`} />
      <Tile label="Hit a system failure" value={pct(totals.interrupted / totals.chats)} tone={totals.interrupted / totals.chats > 0.2 ? 'warn' : undefined}
        detail={`${totals.interrupted.toLocaleString()} chats${includeInterrupted ? ', included below' : ', left out below'}`} />
    </div>
    {filling.length > 0 && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">
      Filling in history from chat timelines on {filling.join(', ')}. Refresh in a minute for working time and quits before this update.
    </p>}
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div role="radiogroup" aria-label="Compare by" className="flex flex-wrap gap-1">
        {DIMENSIONS.map(dimension => <button key={dimension.id} type="button" role="radio" aria-checked={by === dimension.id}
          onClick={() => setBy(dimension.id)}
          className={`h-9 rounded-lg border px-2.5 text-sm font-medium ${by === dimension.id
            ? 'border-neutral-900 bg-neutral-900 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900'
            : 'border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800'}`}>
          {dimension.label}
        </button>)}
      </div>
    </div>
    <div className="flex flex-col gap-1.5 text-sm text-neutral-700 dark:text-neutral-300">
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={includeInterrupted} onChange={event => setIncludeInterrupted(event.target.checked)} className="h-4 w-4" />
        Include {totals.interrupted.toLocaleString()} chats interrupted by system failures
      </label>
      {groups.length > compared.length && <label className="flex items-center gap-2">
        <input type="checkbox" checked={showSmall} onChange={event => setShowSmall(event.target.checked)} className="h-4 w-4" />
        Show {groups.length - compared.length} groups with fewer than {MIN_SESSIONS} chats
      </label>}
    </div>
    {!shown.length && <p className="text-sm text-neutral-600 dark:text-neutral-400">No group has {MIN_SESSIONS} chats yet.</p>}
    {shown.length > 0 && <FleetScoreboard scored={scored} columns={BOARD_COLUMNS} />}
    {shown.length > 0 && <details>
      <summary className="cursor-pointer text-sm font-medium text-neutral-800 dark:text-neutral-200">
        Details per group <span className="font-normal text-neutral-500 dark:text-neutral-400">· every metric and tool mix; green is the best group</span>
      </summary>
    <ul className="mt-2 space-y-3" aria-label={`Evaluation by ${DIMENSIONS.find(dimension => dimension.id === by)?.label}`}>
      {shown.map(group => <li key={`${group.title}:${group.subtitle ?? ''}`}
        className="rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <h3 className="min-w-0 text-sm font-semibold text-neutral-900 [overflow-wrap:anywhere] dark:text-neutral-100">
            {group.title}{group.subtitle && <span className="font-normal text-neutral-500 dark:text-neutral-400"> · {group.subtitle}</span>}
          </h3>
          <span className="text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
            {group.sessions} chats · {group.turns} turns{group.sessions < MIN_SESSIONS ? ' · too few to compare' : ''}
          </span>
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3 md:grid-cols-5">
          {METRICS.map(metric => {
            const value = metric.value(group);
            const top = value !== undefined && group.sessions >= MIN_SESSIONS && best.get(metric.id) === value;
            const detail = value !== undefined ? metric.detail?.(group) : undefined;
            return <div key={metric.id} className="min-w-0" title={metric.hint}>
              <dt className="truncate text-xs text-neutral-600 dark:text-neutral-400">{metric.label}</dt>
              <dd className={`text-sm font-semibold tabular-nums ${top ? 'text-emerald-700 dark:text-emerald-400' : 'text-neutral-900 dark:text-neutral-100'}`}>
                {value === undefined ? <span className="font-normal text-neutral-400">–</span> : metric.format(value)}
              </dd>
              {detail && <dd className="truncate text-xs tabular-nums text-neutral-500 dark:text-neutral-400">{detail}</dd>}
            </div>;
          })}
        </dl>
        <ToolBreakdown group={group} />
      </li>)}
    </ul>
    </details>}
    <p className="text-xs text-neutral-500 dark:text-neutral-400">
      Questions, approvals and tokens are counted from Nov 23. Working time and quits with open todos before this update are rebuilt from chat timelines (approval waits are estimated); person stops count from this update.
      Compare by Computer or Employee to see whether a gap comes from the model or from where it ran.
    </p>
    <details className="text-sm text-neutral-700 dark:text-neutral-300">
      <summary className="cursor-pointer">What each metric means</summary>
      <dl className="mt-1 space-y-1 pl-4">
        {METRICS.map(metric => <div key={metric.id}>
          <dt className="inline font-medium text-neutral-800 dark:text-neutral-200">{metric.label}: </dt>
          <dd className="inline">{metric.hint}</dd>
        </div>)}
      </dl>
    </details>
  </div>;
}
