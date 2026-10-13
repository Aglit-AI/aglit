import { useEffect, useRef, useState } from 'react';
import { PROVIDER_MODELS } from '@aglit-ai/types';
import { getCustomerLocalSetupBridge, type CustomerLocalDraft, type CustomerLocalSetupState,
  type CustomerLocalProvider } from './customerSetupBridge';

const providers: { id: CustomerLocalProvider; label: string }[] = [
  { id: 'codex', label: 'Codex' }, { id: 'claude', label: 'Claude Code' },
  { id: 'grok', label: 'Grok through Codex' }, { id: 'gemini', label: 'Gemini through Codex' },
];
const initialDraft: CustomerLocalDraft = { employeeName: 'My employee', providers: [],
  primaryProvider: null, model: null, systemPrompt: '' };
const button = 'rounded-lg border border-neutral-200 bg-white px-4 py-2 text-sm font-medium text-neutral-950 hover:bg-neutral-50 disabled:opacity-50';

export function CustomerLocalSetupPage() {
  const bridge = getCustomerLocalSetupBridge();
  const [state, setState] = useState<CustomerLocalSetupState | null>(null);
  const [draft, setDraft] = useState<CustomerLocalDraft>(initialDraft);
  const [pending, setPending] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [instructions, setInstructions] = useState<{ command: string; instructions: string } | null>(null);
  const [sshUser, setSshUser] = useState('');
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const live = useRef(true);
  const actionBusy = useRef(false);
  const stopBusy = useRef(false);
  const actionCancelled = useRef(false);
  useEffect(() => setSelectedStep(null), [state?.vm.state]);

  async function readState() {
    if (!bridge) throw new Error('Local setup unavailable');
    const result = await bridge.getState();
    if (result.localSetupAvailable !== true) throw new Error('Local setup unavailable');
    if (live.current) setState(result);
    return result;
  }

  useEffect(() => {
    live.current = true;
    if (!bridge) { setError('Local setup is unavailable. Open the installed Aglit app.'); return; }
    let cancelled = false;
    void (async () => {
      const current = await readState();
      if (cancelled) return;
      if (current.draft) setDraft(current.draft);
      await bridge.detectAccounts();
      const detected = await readState();
      if (cancelled || detected.draft) return;
      const available = detected.detectedAccounts.filter(account => account.status === 'available').map(account => account.provider);
      setDraft(current => ({ ...current, providers: available,
        primaryProvider: current.primaryProvider && available.includes(current.primaryProvider) ? current.primaryProvider : available[0] ?? null }));
    })().catch(() => {
      if (!cancelled) setError('Account detection could not finish. You can still create your VM and retry detection later.');
    });
    return () => { cancelled = true; live.current = false; };
  }, [bridge]);

  const progressing = Boolean(pending || stopping || state?.vm.state === 'creating' ||
    ['starting', 'recovering'].includes(state?.vm.runtime?.state ?? '') ||
    ['installed', 'bootstrapping', 'waiting-for-login'].includes(state?.vm.configuration?.state ?? ''));
  useEffect(() => {
    if (!bridge || !progressing) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try { if (!cancelled) await readState(); }
      catch { if (!cancelled && live.current) setError('Progress could not be refreshed. Reopen local setup to reconnect.'); }
      if (!cancelled) timer = setTimeout(() => void poll(), 2000);
    }
    timer = setTimeout(() => void poll(), 2000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [bridge, progressing]);

  async function run(label: string, action: () => Promise<unknown>) {
    if (!bridge || actionBusy.current || stopBusy.current) return;
    actionBusy.current = true; actionCancelled.current = false;
    setPending(label); setError(null);
    let failed = false;
    try { await action(); }
    catch {
      failed = true;
      if (live.current && !actionCancelled.current) setError('This setup step could not finish. Check the native window and try again.');
    } finally {
      if (live.current) {
        try { await readState(); }
        catch { if (!failed) setError('Progress could not be refreshed. Reopen local setup to reconnect.'); }
      }
      actionBusy.current = false;
      if (live.current) setPending(null);
    }
  }
  async function stop() {
    if (!bridge || stopBusy.current) return;
    stopBusy.current = true; actionCancelled.current = actionBusy.current;
    setStopping(true); setError(null);
    try { await bridge.stopVm(); }
    catch { if (live.current) setError('The VM runtime could not stop. Reopen setup and try again.'); }
    finally {
      if (live.current) {
        try { await readState(); } catch { /* Preserve the stop error. */ }
        setStopping(false);
      }
      stopBusy.current = false;
    }
  }

  const busy = Boolean(pending || stopping);
  const editable = state?.configurationAvailable && state.vm.runtime?.state === 'stopped' && !busy;
  const models = draft.primaryProvider ? PROVIDER_MODELS[draft.primaryProvider].map(model => model.id) : [];
  const currentStep = state?.vm.state === 'enrolled' ? 2 : state?.vm.state === 'setup' ? 1 : 0;
  const step = selectedStep !== null && selectedStep <= (state?.vm.state === 'enrolled' ? 3 : currentStep)
    ? selectedStep : currentStep;
  const steps = ['Create VM', 'Set up VM', 'Accounts & apps', 'Connect anywhere'];
  return (
    <main className="mx-auto min-h-screen max-w-3xl space-y-6 bg-white px-6 py-10 text-neutral-950">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold">Set up your virtual employee</h1>
        <p className="text-neutral-600">Create an isolated VM on this Mac. No Aglit account is required. Anywhere Access starts off.</p>
      </header>
      <nav aria-label="Setup progress">
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {steps.map((label, index) => {
            const accessible = index <= (state?.vm.state === 'enrolled' ? 3 : currentStep);
            const complete = index < currentStep;
            return <li key={label}><button type="button" disabled={!accessible || busy}
              aria-current={step === index ? 'step' : undefined}
              onClick={() => setSelectedStep(index)}
              className={`flex w-full items-center gap-2 rounded-xl border p-3 text-left text-sm transition-colors ${step === index
                ? 'border-neutral-950 bg-neutral-950 text-white'
                : 'border-neutral-200 bg-white text-neutral-600 enabled:hover:bg-neutral-50 disabled:opacity-50'}`}>
              <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-current text-xs">{complete ? '✓' : index + 1}</span>
              <span>{label}{index === 3 && <span className="block text-xs opacity-70">Optional</span>}</span>
            </button></li>;
          })}
        </ol>
      </nav>
      <section hidden={step === 3} className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5" aria-label="VM setup">
        <h2 className="text-lg font-semibold">Your virtual machine</h2>
        {(!state || state.vm.state === 'new') && <button className={`${button} bg-neutral-950 text-white hover:bg-neutral-800`}
          disabled={!bridge || busy} onClick={() => bridge && void run('Creating VM…', () => bridge.createVm())}>Create VM</button>}
        {state?.vm.state === 'creating' && <p role="status">{state.vm.phase ?? 'Creating VM…'}
          {typeof state.vm.downloadedBytes === 'number' ? ` · ${Math.max(0, Math.floor(state.vm.downloadedBytes / 1024 / 1024))} MB downloaded` : ''}</p>}
        {state?.vm.state === 'setup' && <>
          <p>Finish macOS setup in the VM window and enable Remote Login for its local account.</p>
          <button className={button} disabled={busy} onClick={() => bridge && void run('Opening VM setup…', () => bridge.openVmSetup())}>Open VM setup</button>
          <button className={`${button} ml-3`} disabled={busy} onClick={() => bridge && void run('Preparing enrollment…', async () => {
            const result = await bridge.getVmInstructions(); if (live.current) setInstructions(result);
          })}>Show enrollment instructions</button>
          {instructions && <div className="space-y-3">
            <p className="whitespace-pre-wrap text-neutral-600">{instructions.instructions}</p>
            <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg bg-neutral-50 p-3 text-xs"><code>{instructions.command}</code></pre>
            <p className="text-xs text-neutral-600">Run this public-key command in Terminal inside the VM. Your private SSH key stays in the host app.</p>
            <label className="block text-sm">VM account username<input className="mt-1 block rounded-lg border border-neutral-200 px-3 py-2"
              value={sshUser} onChange={event => setSshUser(event.target.value)} autoComplete="off" /></label>
            <button className={button} disabled={busy || !sshUser.trim()} onClick={() => bridge && void run('Enrolling VM…', () => bridge.enrollVm({ sshUser: sshUser.trim() }))}>Enroll VM account</button>
          </div>}
        </>}
        {state?.vm.state === 'enrolled' && <>
          <p>Your VM is enrolled. Activation installs the shared Aglit app and starts its native setup.</p>
          <button className={button} disabled={busy || state.vm.runtime?.state === 'ready'}
            onClick={() => bridge && void run('Activating VM…', () => bridge.activateVm())}>Activate VM</button>
          {state.vm.runtime?.state !== 'stopped' && <button className={`${button} ml-3`} disabled={stopping}
            onClick={() => void stop()}>{stopping ? 'Stopping…' : 'Stop VM runtime'}</button>}
        </>}
        {state?.vm.configuration?.state === 'installed' && <p role="status">The app is installed. Native setup is not complete yet.</p>}
        {state?.vm.configuration?.state === 'bootstrapping' && <p role="status">Setting up native model and computer capabilities inside your VM…</p>}
        {state?.vm.configuration?.state === 'waiting-for-login' && <p role="status">Complete the account step shown inside the VM. You can stop the runtime to cancel and retry.</p>}
        {state?.vm.configuration?.state === 'ready' && <p role="status">Native configuration reports ready. Verify a real model response and computer action inside the VM before considering setup complete.</p>}
        {(state?.vm.configuration?.state === 'error' || state?.vm.runtime?.state === 'error') && <p role="alert">
          {state.vm.runtime?.state === 'stopped' ? 'Setup failed. Choose Activate VM to retry.' : 'Setup failed. Stop the runtime, then activate again to retry.'}</p>}
      </section>
      <section hidden={step !== 2} className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5" aria-label="Optional employee configuration">
        <h2 className="text-lg font-semibold">Model accounts and employee configuration <span className="font-normal text-neutral-500">(optional)</span></h2>
        <p className="text-sm text-neutral-600">Supported local CLI logins are detected on this computer. Select which accounts to copy securely into your owned VM. No credential values are displayed here.</p>
        <button className={button} disabled={!bridge || busy} onClick={() => bridge && void run('Detecting model accounts…', () => bridge.detectAccounts())}>Detect accounts again</button>
        <fieldset disabled={!editable} className="space-y-4">
          {providers.map(provider => {
            const detected = state?.detectedAccounts.find(account => account.provider === provider.id);
            return <label key={provider.id} className="flex items-center gap-3 text-sm">
              <input type="checkbox" checked={draft.providers.includes(provider.id)} disabled={detected?.status !== 'available'}
                onChange={event => setDraft(current => {
                  const selected = event.target.checked ? [...current.providers, provider.id] : current.providers.filter(id => id !== provider.id);
                  const primaryProvider = current.primaryProvider && selected.includes(current.primaryProvider) ? current.primaryProvider : selected[0] ?? null;
                  return { ...current, providers: selected, primaryProvider, model: primaryProvider === current.primaryProvider ? current.model : null };
                })} />
              {provider.label} · {detected?.status === 'available' ? 'Detected' : detected?.status === 'unavailable' ? 'Detection unavailable' : 'Not detected'}
            </label>;
          })}
          <label className="block text-sm">Employee name<input className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
            value={draft.employeeName} maxLength={100} onChange={event => setDraft({ ...draft, employeeName: event.target.value })} /></label>
          <label className="block text-sm">Primary model account<select className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
            value={draft.primaryProvider ?? ''} onChange={event => setDraft({ ...draft, primaryProvider: event.target.value as CustomerLocalProvider || null, model: null })}>
            <option value="">Choose later</option>{providers.filter(provider => draft.providers.includes(provider.id)).map(provider => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
          </select></label>
          <label className="block text-sm">Model<select className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
            value={draft.model ?? ''} onChange={event => setDraft({ ...draft, model: event.target.value || null })}>
            <option value="">Choose later</option>{models.map(model => <option key={model} value={model}>{model}</option>)}
          </select></label>
          <label className="block text-sm">Instructions<textarea className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
            rows={4} maxLength={16000} value={draft.systemPrompt} onChange={event => setDraft({ ...draft, systemPrompt: event.target.value })} /></label>
          <button className={button} disabled={!draft.employeeName.trim()} onClick={() => bridge && void run('Saving configuration…', () => bridge.saveConfiguration({ ...draft, employeeName: draft.employeeName.trim() }))}>Save configuration</button>
        </fieldset>
        {state && !editable && !busy && <p className="text-xs text-neutral-600">Stop the VM runtime before changing configuration.</p>}
      </section>
      {step === 2 && <button className={button} disabled={busy} onClick={() => setSelectedStep(3)}>Continue to optional remote access</button>}
      {state?.vm.state === 'enrolled' && <section hidden={step !== 3} className="space-y-3 rounded-xl border border-neutral-200 bg-white p-5">
        <h2 className="text-lg font-semibold">Aglit account and remote access <span className="font-normal text-neutral-500">(optional)</span></h2>
        <p className="text-sm text-neutral-600">Local VM setup does not require Aglit sign-in. Sign in to access your other devices. Anywhere Access remains off until you separately enable it for the VM.</p>
        <button className={button} disabled={busy || !bridge} onClick={() => bridge && void run('Opening my devices…', () => bridge.openDevices())}>
          {state.signedInAccount ? 'Open my devices' : 'Sign in to Aglit / open my devices'}
        </button>
      </section>}
      {pending && !stopping && <p role="status">{pending}</p>}
      {stopping && <p role="status">Stopping VM runtime…</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </main>
  );
}
