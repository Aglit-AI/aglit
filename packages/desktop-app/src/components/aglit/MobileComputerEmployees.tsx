import { useEffect, useRef, useState } from 'react';
import { getMobileComputersBridge, type MobileComputerPage } from '../../../../host-setup-shared/src/contracts/mobile-computers';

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
  if (!bridge) return null;
  return <section className="border-t border-neutral-200 px-2 py-2" aria-label="Mobile employees">
    <p className="px-2 pb-1 text-xs text-neutral-500">Mobile employees</p>
    {page.computers.map(computer => <button type="button" key={computer.id} disabled={busy} className="block min-h-10 w-full rounded-xl px-3 py-2 text-left text-sm text-neutral-950 hover:bg-neutral-100 disabled:opacity-50"
      onClick={() => { setBusy(true); setError(''); void bridge.select({ id: computer.id }).then(onClose).catch(failure => { if (live.current) { setError(failure.message); setBusy(false); } }); }}>{computer.name}</button>)}
    {page.nextCursor && <button type="button" disabled={busy} className="min-h-10 px-3 text-xs text-neutral-600 underline" onClick={() => void load(page.nextCursor)}>More employees</button>}
    {error && <p role="alert" className="px-2 text-xs text-red-700">{error}</p>}
  </section>;
}
