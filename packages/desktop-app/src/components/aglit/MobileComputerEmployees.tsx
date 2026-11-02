import { useEffect, useRef, useState } from 'react';
import { isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { MonitorSmartphone } from 'lucide-react';
import { getMobileComputersBridge, type MobileComputerPage, type MobileRemoteEmployee } from '../../../../host-setup-shared/src/contracts/mobile-computers';

export function MobileComputerEmployees({ onClose }: { onClose(): void }) {
  const [bridge, setBridge] = useState(getMobileComputersBridge);
  useEffect(() => {
    const update = () => setBridge(getMobileComputersBridge());
    window.addEventListener('aglit-mobile-computers-changed', update);
    update();
    return () => window.removeEventListener('aglit-mobile-computers-changed', update);
  }, []);
  const [remote, setRemote] = useState<MobileRemoteEmployee[]>([]);
  const [remoteError, setRemoteError] = useState('');
  const native = isMobileNativeRuntimeView();
  useEffect(() => {
    let current = true;
    if (!native || !bridge?.listRemote) return;
    void bridge.listRemote().then(result => {
      if (!result || !Array.isArray(result.employees) || result.employees.some(item => !item || typeof item.id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(item.id) || typeof item.name !== 'string' || (item.team !== undefined && typeof item.team !== 'string'))) throw new Error('Employee list unavailable');
      if (current) { setRemote(result.employees); setRemoteError(''); }
    }).catch(() => { if (current) { setRemote([]); setRemoteError('Remote employees unavailable'); } });
    return () => { current = false; };
  }, [bridge, native]);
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
  if (!bridge) return null;
  return <><section aria-label="This Phone" className="space-y-1">
    <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-neutral-500">This Phone</h3>
    {busy && !page.computers.length && <p role="status" className="px-3 py-2 text-xs text-neutral-500">Loading employees…</p>}
    {page.computers.map(computer => <button type="button" key={computer.id} disabled={busy} className="flex min-h-16 w-full items-center gap-3 rounded-[14px] border border-transparent bg-white px-3 py-2.5 text-left text-sm text-neutral-950 hover:border-neutral-200 hover:bg-neutral-50 disabled:opacity-50"
      onClick={() => { setBusy(true); setError(''); void bridge.select({ id: computer.id }).then(onClose).catch(failure => { if (live.current) { setError(failure.message); setBusy(false); } }); }}><span className="grid h-12 w-16 shrink-0 place-items-center rounded-lg bg-neutral-100 text-neutral-500"><MonitorSmartphone size={20} aria-hidden="true" /></span><span className="font-semibold">{computer.id === 'legacy' && computer.name === 'This phone' ? 'Lucas' : computer.name}</span></button>)}
    {page.nextCursor && <button type="button" disabled={busy} className="min-h-10 px-3 text-xs text-neutral-600 underline" onClick={() => void load(page.nextCursor)}>More employees</button>}
    {error && <p role="alert" className="px-2 text-xs text-red-700">{error}</p>}
  </section>
    {native && remote.length > 0 && <section aria-label="Remote employees" className="space-y-1">
      <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-neutral-500">Remote employees</h3>
      {remote.map(employee => <button type="button" key={employee.id} disabled={busy} className="flex min-h-16 w-full items-center gap-3 rounded-[14px] border border-transparent bg-white px-3 py-2.5 text-left text-sm text-neutral-950 hover:border-neutral-200 hover:bg-neutral-50 disabled:opacity-50"
        onClick={() => { setBusy(true); setRemoteError(''); void bridge.selectRemote!({ id: employee.id }).then(onClose).catch(() => { if (live.current) { setRemoteError('Unable to open employee'); setBusy(false); } }); }}>
        <span className="grid h-12 w-16 shrink-0 place-items-center rounded-lg bg-neutral-100 text-neutral-500"><MonitorSmartphone size={20} aria-hidden="true" /></span>
        <span><span className="block font-semibold">{employee.name}</span>{employee.team && <span className="block text-xs text-neutral-500">{employee.team}</span>}</span>
      </button>)}
    </section>}
    {remoteError && <p role="alert" className="px-3 py-2 text-xs text-red-700">{remoteError}</p>}
  </>;
}
