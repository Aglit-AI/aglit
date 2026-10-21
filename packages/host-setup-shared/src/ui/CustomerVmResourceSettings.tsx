import { useEffect, useState } from 'react';
import type { CustomerVmResources, CustomerVmResourceState } from '../contracts/customer-vm-resources';
import { getCustomerLocalSetupBridge } from './customerSetupBridge';

/** Same native settings bridge; local form values never select a VM or grant access. */
export function CustomerVmResourceSettings() {
  const bridge = getCustomerLocalSetupBridge();
  const [state, setState] = useState<CustomerVmResourceState | null>(null);
  const [draft, setDraft] = useState<CustomerVmResources | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = Boolean(bridge?.getVmResources && bridge.saveVmResources && bridge.stopVmForResources);
  const apply = (value: CustomerVmResourceState) => { setState(value); setDraft(value.values); };
  useEffect(() => {
    let current = true;
    if (bridge?.getVmResources) void bridge.getVmResources().then(value => { if (current) apply(value); })
      .catch(() => { if (current) setError('Resources are unavailable. Keep the original VM and reopen its settings.'); });
    return () => { current = false; };
  }, [bridge]);
  async function run(action: () => Promise<unknown>) {
    if (busy || !bridge?.getVmResources) return;
    setBusy(true); setError(null);
    try { await action(); apply(await bridge.getVmResources()); }
    catch { setError('The VM resource operation did not finish. Its original identity and configuration evidence have been preserved.'); }
    finally { setBusy(false); }
  }
  if (!supported) return <p className="text-sm text-neutral-600">Update the installed app to configure VM resources.</p>;
  return <section className="space-y-3 rounded-xl border border-neutral-200 p-4" aria-label="VM resources">
    <h2 className="text-lg font-semibold">VM resources</h2>
    <p className="text-sm text-neutral-600">{state?.changeUnavailableReason === 'native-restart-recovery-unavailable'
      ? 'Mac resources are read-only until this app can safely recover the original VM after an app restart.'
      : 'Stop the VM before changing its CPU, memory or display. Saving keeps the same VM, disk and accounts. Display changes apply at the next start.'}</p>
    {state && draft ? <>
      <fieldset disabled={busy || !state.editable} className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">CPU cores<input type="number" min={state.limits.cpuMin ?? 1} max={state.limits.cpuMax} step={1}
          className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
          value={draft.cpuCount} onChange={event => setDraft({ ...draft, cpuCount: Number(event.target.value) })} /></label>
        <label className="text-sm">Memory (MiB)<input type="number" min={state.limits.memoryMinMiB ?? 2048} max={state.limits.memoryMaxMiB} step={256}
          className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
          value={draft.memoryMiB} onChange={event => setDraft({ ...draft, memoryMiB: Number(event.target.value) })} /></label>
        <label className="col-span-full flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.display !== null}
          onChange={event => setDraft({ ...draft, display: event.target.checked ? { width: 0, height: 0 } : null })} />Preferred startup display</label>
        {draft.display && <>
          <label className="text-sm">Width<input type="number" min={640} max={7680} step={1}
            className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
            value={draft.display.width || ''} onChange={event => setDraft({ ...draft, display: { ...draft.display!, width: Number(event.target.value) } })} /></label>
          <label className="text-sm">Height<input type="number" min={480} max={4320} step={1}
            className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
            value={draft.display.height || ''} onChange={event => setDraft({ ...draft, display: { ...draft.display!, height: Number(event.target.value) } })} /></label>
        </>}
      </fieldset>
      {!state.changeUnavailableReason && <div className="flex flex-wrap gap-2">
        {!state.stopped && <button type="button" disabled={busy} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50"
          onClick={() => void run(() => bridge!.stopVmForResources!())}>Stop VM to edit</button>}
        <button type="button" disabled={busy || !state.editable} className="rounded-lg bg-neutral-950 px-3 py-2 text-sm text-white disabled:opacity-50"
          onClick={() => void run(() => bridge!.saveVmResources!(draft))}>Save resources</button>
        {state.stopped && <button type="button" disabled={busy || !state.editable || !bridge?.startVm} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50"
          onClick={() => { const start = bridge?.startVm; if (start) void run(() => start()); }}>Start VM</button>}
      </div>}
    </> : !error && <p role="status" className="text-sm text-neutral-600">Reading the VM’s current resources…</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </section>;
}
