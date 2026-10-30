import { useEffect, useRef, useState } from 'react';
import type { CustomerHostVmControlState } from '../contracts/customer-host-vm-control';
import { getCustomerLocalSetupBridge } from './customerSetupBridge';

type ControlAction = 'status' | 'start' | 'stop' | 'restart' | 'resize';
const button = 'rounded-lg border border-neutral-200 px-3 py-2 text-sm disabled:opacity-50';
const stateLabels: Record<CustomerHostVmControlState['state'], string> = {
  running: 'Running', stopped: 'Stopped', starting: 'Starting', unavailable: 'Unavailable',
};

/** The native Host chooses its enrolled VM; this view supplies no VM selector. */
export function CustomerVmControls({ disabled = false }: { disabled?: boolean }) {
  const bridge = getCustomerLocalSetupBridge();
  const [state, setState] = useState<CustomerHostVmControlState | null>(null);
  const [pending, setPending] = useState<ControlAction | null>(null);
  const [diskGB,setDiskGB]=useState(64);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const currentAction = useRef<ControlAction | null>(null);

  async function run(action: ControlAction) {
    if (!bridge?.getVmControlState || currentAction.current || (disabled && action !== 'status')) return;
    if ((action === 'start' && (!state?.canStart || !bridge.startVm)) ||
        (action === 'stop' && !state?.canStop) ||
        (action === 'restart' && (!state?.canRestart || !bridge.restartVm)) ||
        (action === 'resize' && (!state?.disk?.canResize || (!bridge.resizeVmDisk&&!bridge.saveVmResources) || !Number.isInteger(diskGB) || diskGB < Math.max(64,state.disk.diskGB+1) || diskGB>1024))) return;
    currentAction.current = action;
    setPending(action); setError(null);
    let failed = false;
    try {
      if (action === 'start') await bridge.startVm!();
      if (action === 'stop') await bridge.stopVm();
      if (action === 'restart') await bridge.restartVm!();
      if (action === 'resize') {if(bridge.resizeVmDisk)await bridge.resizeVmDisk({disk_gb:diskGB});else await bridge.saveVmResources!({operation:'resize_disk',disk_gb:diskGB});}
    } catch {
      failed = true;
      if (mounted.current) setError('The mini computer operation could not finish. Check its status before trying again.');
    } finally {
      try {
        const actual = await bridge.getVmControlState();
        if (mounted.current) {setState(actual);if(action==='status'&&actual.disk)setDiskGB(Math.min(1024,Math.max(64,actual.disk.diskGB+1)));}
      } catch {
        if (mounted.current) {
          setState(null);
          if (!failed) setError('Mini computer status could not be read. Try Refresh.');
        }
      }
      currentAction.current = null;
      if (mounted.current) setPending(null);
    }
  }

  useEffect(() => {
    mounted.current = true;
    void run('status');
    return () => { mounted.current = false; };
  }, [bridge]);

  if (!bridge?.getVmControlState) return <p className="text-sm text-neutral-600">Update the installed app to control your mini computer.</p>;
  const busy = disabled || pending !== null;
  return <section className="space-y-3 rounded-xl border border-neutral-200 p-4" aria-label="Mini computer controls" aria-busy={pending !== null}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">Mini computer</h2>
      <button type="button" className={button} disabled={busy} onClick={() => void run('status')}>Refresh</button>
    </div>
    <p role="status" className="text-sm text-neutral-600">{pending === 'start' ? 'Starting…' : pending === 'stop' ? 'Stopping…'
      : pending === 'resize' ? 'Queuing disk resize…' : pending === 'restart' ? 'Restarting…' : state ? stateLabels[state.state] : pending ? 'Reading status…' : 'Status unavailable'}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={busy || !state?.canStart || !bridge.startVm} onClick={() => void run('start')}>Start</button>
      <button type="button" className={button} disabled={busy || !state?.canStop} onClick={() => void run('stop')}>Stop</button>
      <button type="button" className={button} disabled={busy || !state?.canRestart || !bridge.restartVm} onClick={() => void run('restart')}>Restart</button>
    </div>
    {(bridge.resizeVmDisk||bridge.saveVmResources) && state && !state.disk && <p className="text-sm text-neutral-600">Disk resizing is unavailable on this host.</p>}
    {state?.disk && <div className="space-y-2 border-t border-neutral-200 pt-3">
      <p className="text-sm">Disk capacity: {state.disk.diskGB} GB</p>
      {state.state==='stopped'&&!state.disk.canResize&&!state.disk.pendingDiskGB&&<p className="text-sm text-neutral-600">Start your mini computer before resizing its disk.</p>}
      {state.disk.resizeUnavailableReason && <p className="text-sm text-neutral-600">Disk resizing isn’t supported by this installed Host yet.</p>}
      {state.disk.pendingDiskGB ? <p role="status" className="text-sm text-neutral-600">Resize to {state.disk.pendingDiskGB} GB is pending. Shut down the operating system inside the mini computer, then start it again.</p> : <>
        <label className="flex flex-wrap items-center gap-2 text-sm">New disk capacity (GB)
          <input type="number" min={Math.max(64,state.disk.diskGB+1)} max={1024} step={1} value={diskGB}
            disabled={busy || !state.disk.canResize} onChange={event=>setDiskGB(Number(event.target.value))}
            className="w-24 rounded-lg border border-neutral-300 px-2 py-2"/>
        </label>
        <p className="text-sm text-neutral-600">Grow by at least 1 GB. The resize runs after a full shutdown and start. Pausing keeps the current size.</p>
        <button type="button" className={button} disabled={busy || !state.disk.canResize || (!bridge.resizeVmDisk&&!bridge.saveVmResources) || !Number.isInteger(diskGB) || diskGB<Math.max(64,state.disk.diskGB+1) || diskGB>1024} onClick={()=>void run('resize')}>Resize disk</button>
      </>}
    </div>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </section>;
}
