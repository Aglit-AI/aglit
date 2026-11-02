import { useEffect, useRef, useState } from 'react';
import { MonitorSmartphone, Power, Settings } from 'lucide-react';

export type ComputerEmployeeOption = { id: string; name: string; canStop?: boolean; description?: string; group?: string };
export type ComputerEmployeeSource = {
  label: string;
  grouped?: boolean;
  list(cursor?: string): Promise<{ computers: ComputerEmployeeOption[]; nextCursor?: string }>;
  select(id: string): Promise<void>;
  edit?(id: string): Promise<void>;
  stop?(id: string): Promise<void>;
};

/** One catalog lifecycle for native local computers and authenticated remote directories. */
export function ComputerEmployeeOptions({ source, onClose }: { source: ComputerEmployeeSource; onClose(): void }) {
  const [computers, setComputers] = useState<ComputerEmployeeOption[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [busy, setBusy] = useState(true), [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const live = useRef(true);
  async function load(nextCursor?: string) {
    const request = ++generation.current;
    setBusy(true); setError('');
    try {
      const page = await source.list(nextCursor);
      if (live.current && generation.current === request) {
        setComputers(current => nextCursor ? [...current, ...page.computers] : page.computers);
        setCursor(page.nextCursor);
      }
    } catch (failure) {
      if (live.current && generation.current === request) setError(failure instanceof Error ? failure.message : 'Employees unavailable');
    } finally { if (live.current && generation.current === request) setBusy(false); }
  }
  useEffect(() => {
    live.current = true; setComputers([]); setCursor(undefined); void load();
    return () => { live.current = false; generation.current++; };
  }, [source, revision]);
  async function act(id: string, action: 'select' | 'stop' | 'edit' = 'select') {
    if (busy) return;
    const request = generation.current;
    setBusy(true); setError('');
    try {
      if (action === 'edit' && source.edit) { await source.edit(id); if (live.current && request === generation.current) onClose(); }
      else if (action === 'stop' && source.stop) { await source.stop(id); if (live.current && request === generation.current) await load(); }
      else { await source.select(id); if (live.current && request === generation.current) onClose(); }
    } catch (failure) {
      if (live.current && request === generation.current) setError(failure instanceof Error ? failure.message : 'Employee could not be opened');
    } finally { if (live.current && request === generation.current) setBusy(false); }
  }
  if (!computers.length && !busy && !error) return null;
  return <section aria-label={source.label} className="space-y-1">
    {!source.grouped && <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-neutral-500">{source.label}</h3>}
    {busy && !computers.length && <p role="status" className="px-3 py-2 text-xs text-neutral-500">Loading employees…</p>}
    {Array.from(computers.reduce((groups, computer) => {
      const label = source.grouped ? computer.group || 'Other computers' : '';
      groups.set(label, [...(groups.get(label) || []), computer]);
      return groups;
    }, new Map<string, ComputerEmployeeOption[]>())).map(([label, options]) => <div key={label}>
    {label && <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-neutral-500">{label}</h3>}
    {options.map(computer => <div key={computer.id} className="flex items-center gap-2 rounded-xl px-3 py-2 hover:bg-neutral-50">
      <button type="button" disabled={busy} onClick={() => void act(computer.id)} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left text-sm font-semibold text-neutral-950 disabled:opacity-50">
        <span className="grid h-12 w-16 shrink-0 place-items-center rounded-lg bg-neutral-100 text-neutral-500"><MonitorSmartphone size={20} aria-hidden="true" /></span><span><span className="block">{computer.name}</span>{computer.description && <span className="block text-xs font-normal text-neutral-500">{computer.description}</span>}</span>
      </button>
      {source.edit && <button type="button" disabled={busy} onClick={() => void act(computer.id, 'edit')}
        title={`Agent settings for ${computer.name}`} aria-label={`Agent settings for ${computer.name}`} className="rounded-lg border border-neutral-200 p-2 text-neutral-600 hover:bg-neutral-100"><Settings size={14} aria-hidden="true" /></button>}
      {computer.canStop && source.stop && <button type="button" disabled={busy} onClick={() => void act(computer.id, 'stop')}
        title={`Shut down ${computer.name}`} aria-label={`Shut down ${computer.name}`} className="rounded-lg border border-neutral-200 p-2 text-neutral-600 hover:bg-neutral-100"><Power size={14} /></button>}
    </div>)}</div>)}
    {cursor && <button type="button" disabled={busy} className="min-h-10 px-3 text-xs underline" onClick={() => void load(cursor)}>More employees</button>}
    {error && <><p role="alert" className="px-3 text-xs text-red-700">{error}</p><button type="button" disabled={busy} className="min-h-10 px-3 text-xs underline" onClick={() => setRevision(value => value + 1)}>Retry</button></>}
  </section>;
}
