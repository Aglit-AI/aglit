import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { ActionResultLine, failedOutcome, type ActionOutcome } from './ActionResultLine';
import { TaskReassignForm, type TaskReassignScope } from '../tasks/TaskReassignForm';

export type ForYouAction = { label: string; run: () => Promise<void> | void; bulk?: 'cancel' | 'complete' };
export type ForYouRow = {
  key: string;
  /** data-notification-reason, data-ticket, data-employee-id, data-device-id, data-age-seconds for the row. */
  data?: Record<string, string | number | undefined>;
  group: 'Needs approval' | 'Stopped' | 'Ready for review' | 'Needs a reply';
  title: string;
  reason: string;
  age: string | null;
  employee?: string;
  reassign?: { scope: TaskReassignScope; taskId: string; onCompleted: () => void };
  actions: ForYouAction[];
};

const groups: ForYouRow['group'][] = ['Needs approval', 'Stopped', 'Ready for review', 'Needs a reply'];
const actionClass = 'min-h-8 shrink-0 rounded-md border border-[var(--aglit-color-border)] px-2 text-xs font-medium hover:bg-[var(--aglit-color-raised)] disabled:opacity-50';

export function ForYouList({ rows, onOpen, disabled }: {
  rows: ForYouRow[];
  onOpen: (key: string) => void;
  disabled: boolean;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [held, setHeld] = useState<Record<string, { row: ForYouRow; index: number; status: 'saving' | 'handled' }>>({});
  const [outcomes, setOutcomes] = useState<Record<string, ActionOutcome | null>>({});
  const [reassignKey, setReassignKey] = useState<string | null>(null);
  const [reassignBusy, setReassignBusy] = useState(false);
  const rowLabel = (row: ForYouRow) => String(row.data?.['data-ticket'] || row.title);
  const setOutcome = (key: string, outcome: ActionOutcome | null) =>
    setOutcomes(previous => ({ ...previous, [key]: outcome }));
  const active = useRef(false);
  const available = new Set(rows.map(row => row.key));
  const rowKeys = JSON.stringify([...available]);
  useEffect(() => {
    const current = new Set<string>(JSON.parse(rowKeys));
    setSelected(previous => [...previous].some(key => !current.has(key))
      ? new Set([...previous].filter(key => current.has(key))) : previous);
  }, [rowKeys]);

  const toggle = (keys: string[], checked: boolean) => setSelected(previous => {
    const next = new Set(previous);
    for (const key of keys) checked ? next.add(key) : next.delete(key);
    return next;
  });

  const run = async (entries: { row: ForYouRow; action: ForYouAction; index: number }[]) => {
    if (disabled || active.current || reassignBusy || !entries.length) return;
    active.current = true;
    setHeld(previous => ({ ...previous, ...Object.fromEntries(entries.map(({ row, index }) => [row.key, { row, index, status: 'saving' as const }])) }));
    try {
      for (const { row, action } of entries) {
        const kind = action.bulk ?? 'complete';
        const label = rowLabel(row);
        setOutcome(row.key, { action: kind, result: 'pending', message: `${kind === 'cancel' ? 'Cancelling' : 'Completing'} ${label}…` });
        try {
          await action.run();
          setHeld(previous => ({ ...previous, [row.key]: { ...previous[row.key], status: 'handled' } }));
          setOutcome(row.key, { action: kind, result: 'ok', message: `${label} ${kind === 'cancel' ? 'cancelled' : 'completed'}.` });
          toggle([row.key], false);
        } catch (failure) {
          setHeld(previous => { const next = { ...previous }; delete next[row.key]; return next; });
          setOutcome(row.key, failedOutcome(kind, label, failure));
        }
      }
    } finally { active.current = false; }
  };

  return <div className="space-y-4" aria-busy={active.current}>
    {groups.map(group => {
      const current = rows.filter(row => row.group === group);
      const visible = current.filter(row => !held[row.key]);
      Object.values(held).filter(entry => entry.row.group === group).sort((left, right) => left.index - right.index)
        .forEach(entry => visible.splice(entry.index, 0, entry.row));
      if (!visible.length) return null;
      const eligible = current.filter(row => !held[row.key] && row.actions.some(action => action.bulk));
      const checked = eligible.filter(row => selected.has(row.key));
      const labels = [...new Set(checked.flatMap(row => row.actions.filter(action => action.bulk).map(action => action.label)))];
      return <section key={group} aria-label={group}>
        <div className="mb-1 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="mr-auto text-sm font-semibold">{group} <span className="text-[var(--aglit-color-secondary)]">{current.filter(row => held[row.key]?.status !== 'handled').length}</span></h3>
          {eligible.length > 0 && <label className="flex min-h-8 items-center gap-1.5 text-xs">
            <input type="checkbox" aria-label={`Select all in ${group}`} disabled={disabled || active.current}
              checked={checked.length === eligible.length} onChange={event => toggle(eligible.map(row => row.key), event.target.checked)} />
            Select all in group
          </label>}
          {labels.map(label => <button key={label} type="button" className={actionClass} disabled={disabled || active.current}
            onClick={() => void run(checked.flatMap(row => {
              const action = row.actions.find(candidate => candidate.bulk && candidate.label === label);
              return action ? [{ row, action, index: visible.indexOf(row) }] : [];
            }))}>{label} selected</button>)}
        </div>
        <ul className="divide-y divide-[var(--aglit-color-border)] overflow-hidden rounded-lg border border-[var(--aglit-color-border)]">
          {visible.map((row, index) => {
            const status = held[row.key]?.status;
            const actionBusy = disabled || active.current || reassignBusy || Boolean(status);
            return <li key={row.key} {...row.data} className="px-2 py-1.5">
              <div className="flex min-h-10 items-start gap-2 sm:items-center">
              <div className="flex h-8 w-5 shrink-0 items-center justify-center">
                {row.actions.some(action => action.bulk) && <input type="checkbox" aria-label={`Select ${row.title}`}
                  disabled={actionBusy} checked={selected.has(row.key)} onChange={event => toggle([row.key], event.target.checked)} />}
              </div>
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
                <button type="button" className="group min-w-0 flex-1 basis-40 rounded px-1 py-1 text-left hover:bg-[var(--aglit-color-raised)] disabled:opacity-60"
                  disabled={actionBusy} onClick={() => onOpen(row.key)}>
                  <span className="flex items-center gap-1 text-sm font-medium"><span className="truncate" title={row.title}>{row.title}</span><ChevronRight size={13} aria-hidden="true" className="shrink-0 text-[var(--aglit-color-secondary)]" /></span>
                  <span className="flex min-w-0 items-center gap-1 whitespace-nowrap text-xs text-[var(--aglit-color-secondary)]">
                    <span className="truncate" title={row.reason}>{row.reason}</span>
                    {row.age && <span className="shrink-0">· {row.age}</span>}
                    {row.employee && <span className="truncate" title={row.employee}>· {row.employee}</span>}
                  </span>
                </button>
                <div className="relative flex min-h-8 items-center gap-1.5">
                  {row.actions.map(action => <button key={action.label} type="button" className={actionClass}
                    disabled={actionBusy} onClick={() => action.bulk
                      ? void run([{ row, action, index }]) : void action.run()}>{action.label}</button>)}
                  {row.reassign && <button type="button" className={actionClass} disabled={actionBusy}
                    aria-expanded={reassignKey === row.key} onClick={() => setReassignKey(previous => previous === row.key ? null : row.key)}>Reassign</button>}
                </div>
              </div>
              </div>
              {row.reassign && reassignKey === row.key && <TaskReassignForm scope={row.reassign.scope}
                taskId={row.reassign.taskId} ticket={rowLabel(row)} disabled={disabled || active.current || Boolean(status)}
                onBusyChange={setReassignBusy} onOutcome={outcome => setOutcome(row.key, outcome)} onCompleted={() => {
                  setHeld(previous => ({ ...previous, [row.key]: { row, index, status: 'handled' } }));
                  toggle([row.key], false);
                  row.reassign?.onCompleted();
                }} className="ml-8" />}
              <ActionResultLine outcome={outcomes[row.key]} ticket={rowLabel(row)}
                deviceId={row.reassign?.scope.deviceId} className="ml-8" />
            </li>;
          })}
        </ul>
      </section>;
    })}
  </div>;
}
