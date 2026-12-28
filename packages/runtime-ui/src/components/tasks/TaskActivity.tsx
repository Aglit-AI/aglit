import React from 'react';
import type { P1ChatConversationSummary as Summary } from '@aglit-ai/types';
import { getTaskExecution, getTaskExecutionLabel } from './taskStatus';
import { getTaskAssigneeName } from './TaskCompactMetadata';
import { sanitizeTaskPresentationText } from './taskPresentation';

type Props = {
  columns: { id: string; items: Summary[] }[];
  names?: Map<string, string>;
  tickets: Map<string, string>;
  reason: (summary: Summary) => string | null;
  activity: (summary: Summary) => number;
  onOpen?: (summary: Summary) => void;
};

const quietMs = 10 * 60_000;
const categories = ['Waiting for sync', 'Blocked', 'Queued', 'Quiet', 'Running', 'Review', 'Unknown'] as const;

function classify(summary: Summary, paused: boolean, time: number, now: number) {
  const label = getTaskExecutionLabel(summary);
  const run = getTaskExecution(summary);
  if (label === 'Ready for review') return 'Review';
  if (paused || ['Needs input','Paused','Approval needed','Run failed'].includes(label)) return 'Blocked';
  if (label === 'Queued') return 'Queued';
  if (run?.isActive && (run.state === 'starting' || run.state === 'running'))
    return time > 0 && now - time >= quietMs ? 'Quiet' : 'Running';
  return 'Unknown';
}

export function TaskActivity({ columns, names, tickets, reason, activity, onOpen }: Props) {
  const [filter,setFilter] = React.useState<string>();
  const [now,setNow] = React.useState(Date.now);
  const [limit,setLimit] = React.useState(25);
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const rows = React.useMemo(() => columns.flatMap(column =>
    column.id === 'active' || column.id === 'paused' ? column.items.map(summary => {
      const time = activity(summary);
      const execution = getTaskExecution(summary);
      const waiting = execution?.state === 'waiting' && execution.reason === 'Waiting for sync';
      return { summary, time, kind: waiting && column.id !== 'paused'
        ? 'Waiting for sync' : classify(summary, column.id === 'paused', time, now) };
    }) : []), [columns, activity, now]);
  if (!rows.length) return null;
  const matches = filter ? rows.filter(row => row.kind === filter).sort((a,b) => a.time-b.time) : [];
  return <section aria-label="Agent activity" className="mb-2 min-w-0 shrink-0 text-xs">
    <div className="flex flex-wrap items-center gap-1">
      {categories.map(kind => {
        const count = rows.filter(row => row.kind === kind).length;
        if (!count && kind !== filter) return null;
        return <button key={kind} type="button" aria-expanded={filter === kind}
          onClick={() => { setFilter(kind === filter ? undefined : kind); setLimit(25); }}
          className={'min-h-9 rounded-lg border px-3 font-medium ' + (kind === filter
            ? 'border-blue-500 bg-blue-500/10' : 'border-neutral-400/30 hover:bg-neutral-500/10')}>
          {kind} · {count}
        </button>;
      })}
    </div>
    {filter && <div className="mt-1 max-h-[30dvh] overflow-y-auto rounded-lg border border-neutral-400/30 p-2">
      <p className="mb-1 opacity-75">Oldest activity first · {filter === 'Quiet'
        ? 'Active runs with no recorded update in 10 minutes. Work may still be progressing.'
        : filter === 'Waiting for sync' ? 'Aglit will recheck the registered folder before retrying these runs.'
        : filter === 'Unknown' ? 'No confirmed live execution. Open the task to check its last run.'
        : 'Times show the last recorded activity.'}</p>
      {!matches.length && <p>No remaining tasks in this group.</p>}
      {matches.slice(0,limit).map(({summary,time}) => {
        const owner = getTaskAssigneeName(summary,names) || summary.agentName || summary.employeeId || 'Unassigned';
        const label = getTaskExecutionLabel(summary);
        const detail = sanitizeTaskPresentationText(filter === 'Waiting for sync' ? filter : reason(summary) || getTaskExecution(summary)?.reason || label);
        return <button type="button" key={summary.id} disabled={!onOpen} onClick={() => onOpen?.(summary)}
          className="block w-full break-words border-t border-neutral-400/20 px-1 py-2 text-left enabled:hover:bg-neutral-500/10">
          <strong>{owner} · {tickets.get(summary.id) || summary.id}</strong>
          <span> · {time ? Math.max(0,Math.floor((now-time)/60000))+'m ago' : 'Activity unknown'}</span>
          <span className="block">{sanitizeTaskPresentationText(summary.title)} · {detail || label}</span>
        </button>;
      })}
      {matches.length > limit && <button type="button" className="min-h-10 px-3" onClick={() => setLimit(limit+25)}>Show 25 more</button>}
    </div>}
  </section>;
}
