import { EmployeeConnectionWarning } from './EmployeeConnectionWarning';
import { EmployeeRemovalDialog } from './EmployeeRemovalDialog';
import { EmployeeDeviceList } from './EmployeeDeviceList';
import { HoverScrollTitle } from '../chat/shared/HoverScrollTitle';
import type { EmployeeDeviceInventoryState } from './useEmployeeDeviceInventory';
import { useEffect, useRef, useState } from 'react';
import { MonitorSmartphone, Power, Settings, Plus } from 'lucide-react';
import { Dialog } from '../Dialog';
import { SecureImage } from '../shared/SecureMedia';
import { EmployeeStreamThumbnail } from './EmployeeStreamThumbnail';

export type ComputerEmployeeOption = { id: string; hostDeviceId?: string; name: string; canStop?: boolean; canDelete?: boolean; canSelect?: boolean; preview?: string; desktopPreview?: string; platform?: 'mac' | 'win' | 'linux'; background?: string; description?: string; group?: string; connectionWarning?: string };
export type ComputerEmployeeSource = {
  label: string;
  grouped?: boolean;
  /** At most one employee: offer setup only while none exists. */
  single?: boolean;
  backgroundRefresh?: boolean;
  initialComputers?: ComputerEmployeeOption[];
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
  const [loaded, setLoaded] = useState<{ source: ComputerEmployeeSource; computers: ComputerEmployeeOption[] }>();
  const computers = loaded?.source === source ? loaded.computers : source.initialComputers ?? [];
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [acting, setBusy] = useState(false), [error, setError] = useState('');
  const busy = acting || (loading && !source.backgroundRefresh);
  const [revision, setRevision] = useState(0);
  const [deleting, setDeleting] = useState<ComputerEmployeeOption | null>(null);
  const [settings, setSettings] = useState<ComputerEmployeeOption | null>(null);
  const [settingsTab, setSettingsTab] = useState<'general' | 'delete'>('general');
  const generation = useRef(0);
  const live = useRef(true);
  async function load(nextCursor?: string) {
    const request = ++generation.current;
    setLoading(true); setError('');
    try {
      const page = await source.list(nextCursor);
      if (live.current && generation.current === request) {
        setLoaded(current => ({ source, computers: nextCursor && current?.source === source ? [...current.computers, ...page.computers] : page.computers }));
        setCursor(page.nextCursor);
      }
    } catch (failure) {
      if (live.current && generation.current === request) setError(failure instanceof Error ? failure.message : 'Employees unavailable');
    } finally { if (live.current && generation.current === request) setLoading(false); }
  }
  useEffect(() => {
    live.current = true; setBusy(false); setCursor(undefined); void load();
    return () => { live.current = false; generation.current++; };
  }, [source, revision]);
  async function act(id: string, action: 'select' | 'stop' | 'edit' | 'delete' = 'select') {
    if (busy) return;
    const request = generation.current;
    setBusy(true); setError('');
    try {
      if (action === 'delete' && source.delete) { await source.delete(id); setDeleting(null); setSettings(null); if (live.current && request === generation.current) await load(); }
      else if (action === 'edit' && source.edit) { await source.edit(id); if (live.current && request === generation.current) onClose(); }
      else if (action === 'stop' && source.stop) { await source.stop(id); if (live.current && request === generation.current) await load(); }
      else if (action !== 'select') throw Error('This employee action is unavailable');
      else { await source.select(id); if (live.current && request === generation.current) onClose(); }
    } catch (failure) {
      if (live.current && request === generation.current) setError(failure instanceof Error ? failure.message : 'Employee could not be opened');
    } finally { if (live.current) setBusy(false); }
  }
  async function create() {
    if (busy || !source.create) return;
    setBusy(true); setError('');
    try { await source.create(); if (live.current) onClose(); }
    catch (failure) { if (live.current) setError(failure instanceof Error ? failure.message : 'Employee could not be created'); }
    finally { if (live.current) setBusy(false); }
  }
  if (!computers.length && !loading && !busy && !error && !source.create) return null;
  return <section aria-label={source.label} className="space-y-1">
    {!source.grouped && <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-[var(--aglit-color-secondary)]">{source.label}</h3>}
    {!source.backgroundRefresh && busy && !computers.length && <p role="status" className="px-3 py-2 text-xs text-[var(--aglit-color-secondary)]">Loading employees…</p>}
    {/* Employees are listed by name, and teams by name, everywhere this list appears. */}
    {Array.from([...computers].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })).reduce((groups, computer) => {
      const label = source.grouped ? computer.group || 'Other computers' : '';
      groups.set(label, [...(groups.get(label) || []), computer]);
      return groups;
    }, new Map<string, ComputerEmployeeOption[]>())).sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })).map(([label, options]) => <div key={label}>
    {label && <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-[var(--aglit-color-secondary)]">{label}</h3>}
    {options.map(computer => <div key={computer.id} className="group flex items-center gap-2 rounded-xl px-3 py-2 hover:bg-[var(--aglit-color-raised)]">
      <button type="button" disabled={busy || computer.canSelect === false} onClick={() => void act(computer.id)} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left text-sm font-semibold text-[var(--aglit-color-text)] disabled:opacity-50">
        {computer.desktopPreview ? <EmployeeStreamThumbnail src={computer.desktopPreview} platform={computer.platform} className="h-12 w-16 shrink-0 rounded-lg" /> : <span style={computer.background ? { backgroundColor: computer.background } : undefined} className="relative grid h-12 w-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-[var(--aglit-color-raised)] text-[var(--aglit-color-secondary)]"><MonitorSmartphone size={20} aria-hidden="true" />{computer.preview && <SecureImage src={computer.preview} alt="" loading="eager" className="absolute inset-0 h-full w-full object-cover" fallback={<></>} />}</span>}<span className="min-w-0 flex-1"><span className="flex items-center gap-1.5">{computer.name}
          {computer.connectionWarning && <EmployeeConnectionWarning message={computer.connectionWarning} />}</span>{computer.description && <span className="block text-xs font-normal text-[var(--aglit-color-secondary)]">{computer.description}</span>}
          {computer.hostDeviceId && <HoverScrollTitle autoScrollAfterMs={3000} holdToScroll pixelsPerSecond={18} label={`Devices for ${computer.name}`} className="mt-1 text-[11px] font-normal text-[var(--aglit-color-secondary)]">
            <span className="inline-flex items-center gap-3"><EmployeeDeviceList deviceId={computer.hostDeviceId} employeeName={computer.name} inventory={inventory} includePrimary /></span>
          </HoverScrollTitle>}
        </span>
      </button>
      {(source.edit || computer.canDelete && source.delete) && <button type="button" disabled={busy} onClick={() => {
        if (computer.canDelete && source.delete) { setSettings(computer); setSettingsTab(source.edit ? 'general' : 'delete'); }
        else void act(computer.id, 'edit');
      }} title={`Employee Settings for ${computer.name}`} aria-label={`Employee Settings for ${computer.name}`} className="rounded-lg border border-[var(--aglit-line-soft)] p-2 text-[var(--aglit-color-secondary)] hover:bg-[var(--aglit-color-raised)] sm:[@media(hover:hover)]:opacity-0 sm:[@media(hover:hover)]:group-hover:opacity-100 sm:[@media(hover:hover)]:group-focus-within:opacity-100"><Settings size={14} aria-hidden="true" /></button>}
      {computer.canStop && source.stop && <button type="button" disabled={busy} onClick={() => void act(computer.id, 'stop')}
        title={`Shut down ${computer.name}`} aria-label={`Shut down ${computer.name}`} className="rounded-lg border border-[var(--aglit-line-soft)] p-2 text-[var(--aglit-color-secondary)] hover:bg-[var(--aglit-color-raised)]"><Power size={14} /></button>}
    </div>)}</div>)}
    {settings && !deleting && <Dialog isOpen title="Employee Settings" description={settings.name}
      onClose={() => { if (!busy) setSettings(null); }} maxWidth="sm"
      compactNavigation={false} overlayClassName="employee-settings-overlay">
      <nav aria-label="Employee settings sections" className="mb-4 flex gap-2 border-b border-[var(--aglit-line-soft)]">
        {source.edit && <button type="button" aria-current={settingsTab === 'general'} className="px-3 py-2 aria-[current=true]:border-b-2" onClick={() => setSettingsTab('general')}>General</button>}
        <button type="button" aria-current={settingsTab === 'delete'} className="px-3 py-2 aria-[current=true]:border-b-2" onClick={() => setSettingsTab('delete')}>Delete</button>
      </nav>
      {settingsTab === 'general' ? <button type="button" disabled={busy} className="rounded-lg border px-3 py-2" onClick={() => void act(settings.id, 'edit')}>Open employee configuration</button> :
        <button type="button" disabled={busy} className="rounded-lg bg-[var(--aglit-color-danger)] px-3 py-2 text-[var(--aglit-color-on-primary)]" onClick={() => setDeleting(settings)}>Delete employee</button>}
      {error && <p role="alert" className="mt-3 text-xs text-[var(--aglit-color-danger)]">{error}</p>}
    </Dialog>}
    {deleting && <EmployeeRemovalDialog name={deleting.name} removalKind={source.removalKind ?? 'computer-data'} busy={busy} error={error}
      onConfirm={() => void act(deleting.id, 'delete')} onCancel={() => setDeleting(null)} />}
    {source.create && !(source.single && (loading || busy || computers.length)) && <button type="button" disabled={busy} onClick={() => void create()} className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-sm font-semibold hover:bg-[var(--aglit-color-raised)] disabled:opacity-50"><Plus size={18} aria-hidden="true" />New employee</button>}
    {cursor && <button type="button" disabled={busy} className="min-h-10 px-3 text-xs underline" onClick={() => void load(cursor)}>More employees</button>}
    {error && <><p role="alert" className="px-3 text-xs text-[var(--aglit-color-danger)]">{error}</p><button type="button" disabled={busy} className="min-h-10 px-3 text-xs underline" onClick={() => setRevision(value => value + 1)}>Retry</button></>}
  </section>;
}
