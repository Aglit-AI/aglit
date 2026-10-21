import { useEffect, useRef, useState } from 'react';
import type { CustomerHostVmControlState } from '../contracts/customer-host-vm-control';
import { getCustomerLocalSetupBridge } from './customerSetupBridge';

type ControlAction = 'status' | 'start' | 'stop' | 'restart';
const button = 'rounded-lg border border-neutral-200 px-3 py-2 text-sm disabled:opacity-50';
const stateLabels: Record<CustomerHostVmControlState['state'], string> = {
  running: 'Running', stopped: 'Stopped', starting: 'Starting', unavailable: 'Unavailable',
};

/** The native Host chooses its enrolled VM; this view supplies no VM selector. */
export function CustomerVmControls({ disabled = false }: { disabled?: boolean }) {
  const bridge = getCustomerLocalSetupBridge();
  const [state, setState] = useState<CustomerHostVmControlState | null>(null);
  const [pending, setPending] = useState<ControlAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const currentAction = useRef<ControlAction | null>(null);

  async function run(action: ControlAction) {
    if (!bridge?.getVmControlState || currentAction.current || (disabled && action !== 'status')) return;
    if ((action === 'start' && (!state?.canStart || !bridge.startVm)) ||
        (action === 'stop' && !state?.canStop) ||
        (action === 'restart' && (!state?.canRestart || !bridge.restartVm))) return;
    currentAction.current = action;
    setPending(action); setError(null);
    let failed = false;
    try {
      if (action === 'start') await bridge.startVm!();
      if (action === 'stop') await bridge.stopVm();
      if (action === 'restart') await bridge.restartVm!();
    } catch {
      failed = true;
      if (mounted.current) setError('The mini computer operation could not finish. Check its status before trying again.');
    } finally {
      try {
        const actual = await bridge.getVmControlState();
        if (mounted.current) setState(actual);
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
      : pending === 'restart' ? 'Restarting…' : state ? stateLabels[state.state] : pending ? 'Reading status…' : 'Status unavailable'}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={busy || !state?.canStart || !bridge.startVm} onClick={() => void run('start')}>Start</button>
      <button type="button" className={button} disabled={busy || !state?.canStop} onClick={() => void run('stop')}>Stop</button>
      <button type="button" className={button} disabled={busy || !state?.canRestart || !bridge.restartVm} onClick={() => void run('restart')}>Restart</button>
    </div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </section>;
}
