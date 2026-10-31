import { useEffect, useRef, useState } from 'react';
import { MonitorSmartphone } from 'lucide-react';
import { getMobileComputersBridge, parseRemoteMobileComputerSelection, type MobileComputersBridge, type MobileComputerPage } from '../../../../host-setup-shared/src/contracts/mobile-computers';

export function MobileComputerEmployees({ onClose }: { onClose(): void }) {
  const bridge = getMobileComputersBridge();
  const [page, setPage] = useState<MobileComputerPage>({ computers: [] });
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const live = useRef(true);
  async function load(cursor?: string) {
    if (!bridge) return;
    setBusy(true); setError('');
    try {
      const next = await bridge.list(cursor ? { cursor } : undefined);
      if (!next || Object.keys(next).some(key => !['computers', 'nextCursor'].includes(key)) || !Array.isArray(next.computers) || next.computers.length > 100 ||
          next.computers.some(item => !item || Object.keys(item).sort().join(',') !== 'id,name' || typeof item.id !== 'string' || !/^(legacy|[a-f0-9-]{36})$/.test(item.id) || typeof item.name !== 'string' || item.name.length > 120) ||
          (next.nextCursor !== undefined && (typeof next.nextCursor !== 'string' || !/^(legacy|[a-f0-9-]{36})$/.test(next.nextCursor)))) throw new Error('Mobile employee list unavailable');
      if (live.current) setPage(current => ({ computers: cursor ? [...current.computers, ...next.computers] : next.computers, ...(next.nextCursor ? { nextCursor: next.nextCursor } : {}) }));
    } catch (failure) { if (live.current) setError(failure instanceof Error ? failure.message : 'Mobile employees unavailable'); }
    finally { if (live.current) setBusy(false); }
  }
  useEffect(() => { live.current = true; if (bridge) void load(); return () => { live.current = false; }; }, [bridge]);
  if (!bridge || (!page.computers.length && !busy && !error)) return null;
  return <><section aria-label="This Phone" className="space-y-1">
    <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-neutral-500">This Phone</h3>
    {busy && !page.computers.length && <p role="status" className="px-3 py-2 text-xs text-neutral-500">Loading employees…</p>}
    {page.computers.map(computer => <button type="button" key={computer.id} disabled={busy} className="flex min-h-16 w-full items-center gap-3 rounded-[14px] border border-transparent bg-white px-3 py-2.5 text-left text-sm text-neutral-950 hover:border-neutral-200 hover:bg-neutral-50 disabled:opacity-50"
      onClick={() => { setBusy(true); setError(''); void bridge.select({ id: computer.id }).then(onClose).catch(failure => { if (live.current) { setError(failure.message); setBusy(false); } }); }}><span className="grid h-12 w-16 shrink-0 place-items-center rounded-lg bg-neutral-100 text-neutral-500"><MonitorSmartphone size={20} aria-hidden="true" /></span><span className="font-semibold">{computer.id === 'legacy' && computer.name === 'This phone' ? 'Lucas' : computer.name}</span></button>)}
    {page.nextCursor && <button type="button" disabled={busy} className="min-h-10 px-3 text-xs text-neutral-600 underline" onClick={() => void load(page.nextCursor)}>More employees</button>}
    {error && <p role="alert" className="px-2 text-xs text-red-700">{error}</p>}
  </section><RemoteComputerEmployees bridge={bridge} onClose={onClose} /></>;
}

function RemoteComputerEmployees({ bridge, onClose }: { bridge: MobileComputersBridge; onClose(): void }) {
  const [computers, setComputers] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    let current = true;
    if (bridge.listRemote) {
      setBusy(true); setError('');
      void bridge.listRemote().then(page => {
        if (!page || Object.keys(page).join(',') !== 'computers' || !Array.isArray(page.computers) || page.computers.length > 1000 ||
            page.computers.some(item => {
              try { parseRemoteMobileComputerSelection({ id: item.id }); } catch { return true; }
              return Object.keys(item).sort().join(',') !== 'id,name' || typeof item.name !== 'string' || item.name.length > 256;
            })) throw new Error('Remote employee list unavailable');
        if (current) setComputers(page.computers);
      }).catch(failure => { if (current) { setComputers([]); setError(failure.message); } })
        .finally(() => { if (current) setBusy(false); });
    }
    return () => { current = false; live.current = false; };
  }, [bridge, revision]);
  if (!bridge.listRemote || !bridge.selectRemote) return null;
  return <section aria-label="Other computers" className="space-y-1">
    <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-neutral-500">Other computers</h3>
    {busy && !computers.length && <p role="status" className="px-3 py-2 text-xs text-neutral-500">Loading employees…</p>}
    {computers.map(computer => <button type="button" key={computer.id} disabled={busy}
      className="flex min-h-16 w-full items-center gap-3 rounded-[14px] border border-transparent bg-white px-3 py-2.5 text-left text-sm text-neutral-950 hover:border-neutral-200 hover:bg-neutral-50 disabled:opacity-50"
      onClick={() => { setBusy(true); setError(''); void bridge.selectRemote!({ id: computer.id }).then(onClose).catch(failure => { if (live.current) { setError(failure.message); setBusy(false); } }); }}>
      <span className="grid h-12 w-16 shrink-0 place-items-center rounded-lg bg-neutral-100 text-neutral-500"><MonitorSmartphone size={20} aria-hidden="true" /></span>
      <span className="font-semibold">{computer.name}</span>
    </button>)}
    {error && <><p role="alert" className="px-3 text-xs text-red-700">{error}</p><button type="button" disabled={busy} className="min-h-10 px-3 text-xs underline" onClick={() => setRevision(value => value + 1)}>Retry</button></>}
  </section>;
}
