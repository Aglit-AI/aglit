import { useEffect, useRef, useState } from 'react';
import type { CustomerSetupBridge, CustomerSetupState } from './customerSetupBridge';

type VmInstructions = Awaited<ReturnType<CustomerSetupBridge['getVmInstructions']>>;

export function CustomerVmSetup({ state, bridge, ownerEmail, onState, busy, onBusy }: {
  state: CustomerSetupState;
  bridge: CustomerSetupBridge;
  ownerEmail: string;
  onState: (state: CustomerSetupState) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const [instructions, setInstructions] = useState<VmInstructions | null>(null);
  const [sshUser, setSshUser] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  const actionInFlight = useRef(false);
  const stopInFlight = useRef(false);
  const actionCancelled = useRef(false);
  const owner = useRef(ownerEmail);
  owner.current = ownerEmail;
  const methodsAvailable = ['createVm', 'getVmInstructions', 'enrollVm', 'activateVm', 'stopVm']
    .every(method => typeof bridge[method as keyof CustomerSetupBridge] === 'function');
  const progressing = Boolean(pending || stopping || state.vm.state === 'creating' ||
    state.vm.runtime?.state === 'starting' || state.vm.runtime?.state === 'recovering' ||
    state.vm.configuration?.state === 'waiting-for-login');

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    if (!progressing) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const result = await bridge.getState();
        if (!stopped && active.current && result.ownerEmail.toLowerCase() === owner.current.toLowerCase()) onState(result);
      } catch {
        if (!stopped && active.current) setError('VM progress could not be refreshed. Reopen setup to reconnect.');
      }
      if (!stopped) timer = setTimeout(() => void refresh(), 2000);
    };
    timer = setTimeout(() => void refresh(), 2000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [progressing, bridge, onState]);

  async function run(label: string, action: () => Promise<unknown>) {
    if (busy || actionInFlight.current || stopInFlight.current || !methodsAvailable) return;
    actionInFlight.current = true;
    actionCancelled.current = false;
    const expectedOwner = ownerEmail;
    setPending(label);
    setError(null);
    onBusy(true);
    let actionFailed = false;
    try {
      await action();
    } catch {
      actionFailed = true;
      if (!actionCancelled.current && active.current && owner.current === expectedOwner) setError('The VM step could not be completed. Check the native setup window and try again.');
    } finally {
      // Native work can complete partially before reporting failure. Refresh the
      // authoritative step before retrying, without replacing the original error.
      if (active.current && owner.current === expectedOwner) {
        try {
          const result = await bridge.getState();
          if (active.current && owner.current === expectedOwner) {
            if (result.ownerEmail.toLowerCase() !== expectedOwner.toLowerCase()) throw new Error('Owner changed');
            onState(result);
          }
        } catch {
          if (!actionFailed && active.current && owner.current === expectedOwner)
            setError('VM progress could not be refreshed. Reopen setup to reconnect.');
        }
      }
      actionInFlight.current = false;
      if (active.current && owner.current === expectedOwner) {
        setPending(null);
        onBusy(stopInFlight.current);
      }
    }
  }

  async function stopRuntime() {
    // The native stop action cancels the guest login wait. Other lifecycle and
    // account operations stay serialized; cancellation never edits configuration.
    const waitingForLogin = state.vm.configuration?.state === 'waiting-for-login';
    if (!methodsAvailable || stopInFlight.current || (busy && (!waitingForLogin || !actionInFlight.current))) return;
    const expectedOwner = ownerEmail;
    stopInFlight.current = true;
    if (actionInFlight.current) actionCancelled.current = true;
    setStopping(true);
    setError(null);
    onBusy(true);
    let stopFailed = false;
    try {
      await bridge.stopVm();
    } catch {
      stopFailed = true;
      if (active.current && owner.current === expectedOwner)
        setError('The VM runtime could not be stopped. Reopen setup to reconnect and try again.');
    } finally {
      if (active.current && owner.current === expectedOwner) {
        try {
          const result = await bridge.getState();
          if (active.current && owner.current === expectedOwner) {
            if (result.ownerEmail.toLowerCase() !== expectedOwner.toLowerCase()) throw new Error('Owner changed');
            onState(result);
          }
        } catch {
          if (!stopFailed && active.current && owner.current === expectedOwner)
            setError('VM progress could not be refreshed. Reopen setup to reconnect.');
        }
      }
      stopInFlight.current = false;
      if (active.current && owner.current === expectedOwner) {
        setStopping(false);
        onBusy(actionInFlight.current);
      }
    }
  }

  const button = 'rounded-lg border border-neutral-300 px-4 py-2 text-sm disabled:opacity-50';
  const disabled = busy || !methodsAvailable;
  return (
    <section className="mx-auto max-w-3xl space-y-4 px-4 pb-8 text-sm" aria-label="Virtual machine setup">
      <h2 className="text-lg font-semibold">Set up your virtual machine</h2>
      {!methodsAvailable && <p role="status">VM setup is unavailable in this version of the app.</p>}
      {!state.setup && <p>Save your configuration above before creating a VM.</p>}
      {state.vm.state === 'new' && (
        <button className={button} disabled={disabled || !state.setup}
          onClick={() => void run('Creating VM…', () => bridge.createVm())}>Create VM</button>
      )}
      {state.vm.state === 'creating' && <p role="status">
        Creating your VM{state.vm.phase ? `: ${state.vm.phase}` : '…'}
        {typeof state.vm.downloadedBytes === 'number' && Number.isFinite(state.vm.downloadedBytes)
          ? ` (${Math.max(0, Math.floor(state.vm.downloadedBytes / 1024 / 1024))} MB downloaded)` : ''}
      </p>}
      {state.vm.state === 'setup' && <>
        <button className={button} disabled={disabled || typeof bridge.openVmSetup !== 'function'}
          onClick={() => void run('Opening VM setup…', () => {
            if (typeof bridge.openVmSetup !== 'function') throw new Error('VM setup window unavailable');
            return bridge.openVmSetup();
          })}>Open VM setup</button>
        <p>Complete macOS setup in the VM window. Enable Remote Login inside the VM, then enroll the VM account.</p>
        <button className={button} disabled={disabled}
          onClick={() => void run('Preparing VM instructions…', async () => {
            const result = await bridge.getVmInstructions();
            if (active.current) setInstructions(result);
          })}>Show VM enrollment instructions</button>
        {instructions && <div className="space-y-3 rounded-lg border border-neutral-200 p-4">
          <p className="whitespace-pre-wrap">{instructions.instructions}</p>
          <p>Run this command in Terminal inside your VM:</p>
          <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-neutral-100 p-3 text-xs"><code>{instructions.command}</code></pre>
          <p className="text-xs text-neutral-600">This command contains your VM’s public SSH key. Your private key stays in the host app.</p>
          <label className="block">VM account username
            <input value={sshUser} onChange={event => setSshUser(event.target.value)} autoComplete="off"
              className="mt-1 block rounded-lg border border-neutral-300 px-3 py-2" />
          </label>
          <button className={button} disabled={disabled || !sshUser.trim()}
            onClick={() => void run('Enrolling VM…', () => bridge.enrollVm({ sshUser: sshUser.trim() }))}>Enroll VM account</button>
        </div>}
      </>}
      {state.vm.state === 'enrolled' && <>
        <p>Your VM is enrolled. Activation asks for permission to install and open Aglit inside this VM.</p>
        <button className={button} disabled={disabled || !state.setup || state.vm.runtime?.state === 'ready'}
          onClick={() => void run('Activating VM…', () => bridge.activateVm())}>Activate VM</button>
        {state.vm.runtime && state.vm.runtime.state !== 'stopped' && <button className={`${button} ml-3`}
          disabled={!methodsAvailable || stopping || (busy && (state.vm.configuration?.state !== 'waiting-for-login' || !actionInFlight.current))}
          onClick={() => void stopRuntime()}>
          {stopping ? 'Stopping…' : state.vm.configuration?.state === 'error' ? 'Stop to retry setup' : 'Stop VM runtime'}
        </button>}
      </>}
      {state.vm.runtime?.state === 'ready' && state.vm.configuration?.state !== 'ready' &&
        state.vm.configuration?.state !== 'error' && <p role="status">
          Aglit is open inside your VM. Sign in there with the same Aglit account used for this setup to apply your saved employee configuration. Setup is waiting for guest sign-in. You can stop the VM runtime to cancel this wait and activate it again when ready.
        </p>}
      {state.vm.configuration?.state === 'ready' && <p role="status">
        Your saved employee configuration has been applied inside the VM. Verify a model response and computer action there to complete validation.
      </p>}
      {state.vm.configuration?.state === 'error' && <p role="alert">
        {state.vm.runtime?.state === 'stopped'
          ? 'Your employee configuration could not be applied inside the VM. Choose Activate VM to retry and sign in with the same Aglit account.'
          : 'Your employee configuration could not be applied inside the VM. Choose Stop to retry setup, wait for the runtime to stop, then choose Activate VM and sign in with the same Aglit account.'}
      </p>}
      {state.vm.runtime?.state === 'error' && <p role="alert">VM activation failed. Check the native setup window and try again.</p>}
      {stopping ? <p role="status">Stopping VM runtime and cancelling guest sign-in…</p> : pending && <p role="status">{pending}</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </section>
  );
}
