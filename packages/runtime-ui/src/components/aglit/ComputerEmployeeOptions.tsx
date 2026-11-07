import { EmployeeDeviceList } from './EmployeeDeviceList';
import { HoverScrollTitle } from '../chat/shared/HoverScrollTitle';
import type { EmployeeDeviceInventoryState } from './useEmployeeDeviceInventory';
import { useEffect, useRef, useState } from 'react';
import { MonitorSmartphone, Power, Settings, Plus, Trash2 } from 'lucide-react';
import { SecureImage } from '../shared/SecureMedia';
import { EmployeeStreamThumbnail } from './EmployeeStreamThumbnail';

export type ComputerEmployeeOption = { id: string; hostDeviceId?: string; name: string; canStop?: boolean; canDelete?: boolean; canSelect?: boolean; preview?: string; desktopPreview?: string; platform?: 'mac' | 'win' | 'linux'; background?: string; description?: string; group?: string };
export type ComputerEmployeeSource = {
  label: string;
  grouped?: boolean;
  removalKind?: 'registration' | 'computer-data';
  list(cursor?: string): Promise<{ computers: ComputerEmployeeOption[]; nextCursor?: string }>;
  create?(): Promise<void>;
  delete?(id: string): Promise<void>;
  select(id: string): Promise<void>;
  edit?(id: string): Promise<void>;
  stop?(id: string): Promise<void>;
};

/** One catalog lifecycle for native local computers and authenticated remote directories. */
export function ComputerEmployeeOptions({ source, onClose, inventory }: { source: ComputerEmployeeSource; onClose(): void; inventory?: EmployeeDeviceInventoryState }) {
  const [computers, setComputers] = useState<ComputerEmployeeOption[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [busy, setBusy] = useState(true), [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [deleting, setDeleting] = useState<ComputerEmployeeOption | null>(null);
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
  async function act(id: string, action: 'select' | 'stop' | 'edit' | 'delete' = 'select') {
    if (busy) return;
    const request = generation.current;
    setBusy(true); setError('');
    try {
      if (action === 'delete' && source.delete) { await source.delete(id); setDeleting(null); if (live.current && request === generation.current) await load(); }
      else if (action === 'edit' && source.edit) { await source.edit(id); if (live.current && request === generation.current) onClose(); }
      else if (action === 'stop' && source.stop) { await source.stop(id); if (live.current && request === generation.current) await load(); }
      else if (action !== 'select') throw Error('This employee action is unavailable');
      else { await source.select(id); if (live.current && request === generation.current) onClose(); }
    } catch (failure) {
      if (live.current && request === generation.current) setError(failure instanceof Error ? failure.message : 'Employee could not be opened');
    } finally { if (live.current && request === generation.current) setBusy(false); }
  }
  async function create() {
    if (busy || !source.create) return;
    setBusy(true); setError('');
    try { await source.create(); if (live.current) onClose(); }
    catch (failure) { if (live.current) setError(failure instanceof Error ? failure.message : 'Employee could not be created'); }
    finally { if (live.current) setBusy(false); }
  }
  if (!computers.length && !busy && !error && !source.create) return null;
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
      <button type="button" disabled={busy || computer.canSelect === false} onClick={() => void act(computer.id)} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left text-sm font-semibold text-neutral-950 disabled:opacity-50">
        {computer.desktopPreview ? <EmployeeStreamThumbnail src={computer.desktopPreview} platform={computer.platform} className="h-12 w-16 shrink-0 rounded-lg" /> : <span style={computer.background ? { backgroundColor: computer.background } : undefined} className="relative grid h-12 w-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-neutral-100 text-neutral-500"><MonitorSmartphone size={20} aria-hidden="true" />{computer.preview && <SecureImage src={computer.preview} alt="" loading="eager" className="absolute inset-0 h-full w-full object-cover" fallback={<></>} />}</span>}<span className="min-w-0 flex-1"><span className="block">{computer.name}</span>{computer.description && <span className="block text-xs font-normal text-neutral-500">{computer.description}</span>}
          {computer.hostDeviceId && <HoverScrollTitle holdToScroll pixelsPerSecond={18} label={`Devices for ${computer.name}`} className="mt-1 text-[11px] font-normal text-neutral-500">
            <span className="inline-flex items-center gap-3"><EmployeeDeviceList deviceId={computer.hostDeviceId} employeeName={computer.name} inventory={inventory} includePrimary /></span>
          </HoverScrollTitle>}
        </span>
      </button>
      <button type="button" disabled={busy || !source.edit} onClick={() => void act(computer.id, 'edit')}
        title={`Agent settings for ${computer.name}`} aria-label={`Agent settings for ${computer.name}`} className="rounded-lg border border-neutral-200 p-2 text-neutral-600 hover:bg-neutral-100"><Settings size={14} aria-hidden="true" /></button>
      <button type="button" disabled={busy || !computer.canDelete || !source.delete} onClick={() => setDeleting(computer)} title={`Remove ${computer.name}`} aria-label={`Remove ${computer.name}`} className="rounded-lg border border-neutral-200 p-2 text-neutral-600 hover:bg-red-50 hover:text-red-700"><Trash2 size={14} aria-hidden="true" /></button>
      {computer.canStop && source.stop && <button type="button" disabled={busy} onClick={() => void act(computer.id, 'stop')}
        title={`Shut down ${computer.name}`} aria-label={`Shut down ${computer.name}`} className="rounded-lg border border-neutral-200 p-2 text-neutral-600 hover:bg-neutral-100"><Power size={14} /></button>}
    </div>)}</div>)}
    {deleting && <div role="alertdialog" aria-label={`Remove ${deleting.name}?`} className="mx-3 rounded-xl border border-red-200 p-3 text-sm">
      <p>{source.removalKind === 'registration' ? <>Remove {deleting.name} from your employees and disconnect its remote access? Its files, chats and saved computer data will be kept. Other employees are unaffected.</> : <>Permanently remove {deleting.name} and delete only this employee’s isolated mini computer data, including files, chats, browser data and saved assets? Other employees and this physical computer’s unrelated data are unaffected. <strong>This cannot be undone.</strong></>}</p>
      <div className="mt-2 flex gap-3"><button type="button" disabled={busy} onClick={() => void act(deleting.id, 'delete')} className="min-h-11 rounded-lg bg-red-700 px-3 font-semibold text-white">Remove employee</button><button type="button" disabled={busy} onClick={() => setDeleting(null)} className="min-h-11 px-3">Cancel</button></div>
    </div>}
    {source.create && <button type="button" disabled={busy} onClick={() => void create()} className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-sm font-semibold hover:bg-neutral-100 disabled:opacity-50"><Plus size={18} aria-hidden="true" />New employee</button>}
    {cursor && <button type="button" disabled={busy} className="min-h-10 px-3 text-xs underline" onClick={() => void load(cursor)}>More employees</button>}
    {error && <><p role="alert" className="px-3 text-xs text-red-700">{error}</p><button type="button" disabled={busy} className="min-h-10 px-3 text-xs underline" onClick={() => setRevision(value => value + 1)}>Retry</button></>}
  </section>;
}
