import { useEffect, useState } from 'react';
import { Power } from 'lucide-react';
import type { CustomerHostComputerOption, CustomerHostComputersBridge } from '../../../../host-setup-shared/src/contracts/customer-host-computers';

export function HostComputerOptions({ onClose }: { onClose(): void }) {
  const bridge = (window as unknown as { electronAPI?: { hostComputers?: CustomerHostComputersBridge } }).electronAPI?.hostComputers;
  const [computers, setComputers] = useState<CustomerHostComputerOption[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge) return; let cancelled = false;
    void bridge.list().then(value => { if (!cancelled) setComputers(value); }).catch(() => {});
    return () => { cancelled = true; };
  }, [bridge]);
  async function act(computer: CustomerHostComputerOption, shutdown: boolean) {
    if (!bridge || busy) return; setBusy(true); setError(null);
    try {
      if (shutdown) { await bridge.shutdown(computer.id); setComputers(await bridge.list()); }
      else { await bridge.select(computer.id); onClose(); }
    } catch { setError('Your mini computer could not be opened or stopped. Try again.'); }
    finally { setBusy(false); }
  }
  if (!computers.length) return null;
  return <section aria-label="On this computer" className="space-y-1">
    <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-neutral-500">On this computer</h3>
    {computers.map(computer => <div key={computer.id} className="flex items-center gap-2 rounded-xl px-3 py-2 hover:bg-neutral-50">
      <button type="button" disabled={busy} onClick={() => void act(computer, false)} className="min-w-0 flex-1 text-left text-[13px] font-semibold text-neutral-950">{computer.name}</button>
      {computer.controls.canStop && <button type="button" disabled={busy} onClick={() => void act(computer, true)}
        title={`Shut down ${computer.name}`} aria-label={`Shut down ${computer.name}`} className="rounded-lg border border-neutral-200 p-2 text-neutral-600 hover:bg-neutral-100"><Power size={14} /></button>}
    </div>)}
    {error && <p role="alert" className="px-3 text-xs text-red-700">{error}</p>}
  </section>;
}
