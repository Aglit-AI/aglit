import { CustomerProgressRing } from './CustomerProgressRing';
import { CustomerVmControls } from './CustomerVmControls';
import { CustomerVmResourceSettings } from './CustomerVmResourceSettings';
import { useEffect, useRef, useState } from 'react';
import { PROVIDER_MODELS, getDefaultModel } from '@aglit-ai/types';
import { customerDefaultEmployeeName, customerLocalProviders } from '../contracts/customer-local-setup-contract';
import { getCustomerLocalSetupBridge, type CustomerLocalDraft, type CustomerLocalSetupState } from './customerSetupBridge';
import { customerSetupFailureMessage } from './customerSetupFailureMessage';

const providers = customerLocalProviders.map(id => ({ id, label: 'ChatGPT / Codex' }));
const initialDraft: CustomerLocalDraft = { employeeName: customerDefaultEmployeeName, providers: [],
  primaryProvider: null, model: null, systemPrompt: '' };
const buttonLayout = 'rounded-lg border border-neutral-200 px-4 py-2 text-sm font-medium disabled:opacity-50';
const button = `${buttonLayout} bg-white text-neutral-950 hover:bg-neutral-50`;
const primaryButton = `${buttonLayout} bg-neutral-950 text-white hover:bg-neutral-800`;

export function CustomerLocalSetupPage({ embedded = false }: { embedded?: boolean } = {}) {
  const bridge = getCustomerLocalSetupBridge();
  const [state, setState] = useState<CustomerLocalSetupState | null>(null);
  const [draft, setDraft] = useState<CustomerLocalDraft>(initialDraft);
  const [pending, setPending] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [instructions, setInstructions] = useState<{ command: string; instructions: string } | null>(null);
  const [sshUser, setSshUser] = useState('');
  const [selectedStep, setSelectedStep] = useState<number | null>(embedded ? 1 : null);
  const [initializing, setInitializing] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [downloadedFactorySelected, setDownloadedFactorySelected] = useState(false);
  const live = useRef(true);
  const actionBusy = useRef(false);
  const stopBusy = useRef(false);
  const actionCancelled = useRef(false);
  const automaticPreparation = useRef(false);
  const automaticActivation = useRef(false);
  const automaticEnrollment = useRef(false);
  useEffect(() => setSelectedStep(embedded ? 1 : null), [state?.vm.state, embedded]);

  async function readState(shouldApply = () => live.current) {
    if (!bridge) throw new Error('Local setup unavailable');
    const result = await bridge.getState();
    if (result.localSetupAvailable !== true) throw new Error('Local setup unavailable');
    if (shouldApply()) setState(result);
    return result;
  }

  useEffect(() => {
    live.current = true;
    if (!bridge) { setInitializing(false); setError('Local setup is unavailable. Open the installed Aglit app.'); return; }
    let cancelled = false;
    setInitializing(true);
    setError(null);
    void (async () => {
      let current: CustomerLocalSetupState;
      try { current = await readState(() => !cancelled && live.current); }
      catch {
        if (!cancelled) setError('Aglit couldn’t load setup. Try again.');
        return;
      }
      if (cancelled) return;
      if (current.draft) setDraft(current.draft);
      if (current.vm.configuration?.state === 'bootstrapping' ||
          ['starting', 'recovering'].includes(current.vm.runtime?.state ?? '')) return;
      await bridge.detectAccounts();
      const detected = await readState(() => !cancelled && live.current);
      if (cancelled || detected.draft) return;
      const available = detected.detectedAccounts.filter(account => account.status === 'available').map(account => account.provider);
      setDraft(current => {
        const primaryProvider = current.primaryProvider && available.includes(current.primaryProvider) ? current.primaryProvider : available[0] ?? null;
        return { ...current, providers: available, primaryProvider,
          model: primaryProvider ? current.model ?? getDefaultModel(primaryProvider)?.id ?? null : null };
      });
    })().catch(() => {
      if (!cancelled) setError('We couldn’t check your AI accounts. You can still set up your mini computer and check again later.');
    }).finally(() => { if (!cancelled) setInitializing(false); });
    return () => { cancelled = true; live.current = false; };
  }, [bridge, loadAttempt]);

  const factorySetup = state?.platform.os === 'mac' && state.vm.setupMethod === 'factory';
  const vendorSetup = state?.platform.os === 'mac' && state.vm.setupMethod === 'vendor';
  const factoryPending = factorySetup && state?.vm.state === 'setup' &&
    ['preparing', 'account-enrolled'].includes(state.vm.factoryCheckpoint ?? '');
  const progressing = Boolean(pending || stopping || state?.vm.state === 'creating' || factoryPending ||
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
    catch (failure) {
      failed = true;
      if (live.current && !actionCancelled.current) setError(customerSetupFailureMessage(failure));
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
    catch { if (live.current) setError('Your mini computer could not stop. Reopen setup and try again.'); }
    finally {
      if (live.current) {
        try { await readState(); } catch { /* Preserve the stop error. */ }
        setStopping(false);
      }
      stopBusy.current = false;
    }
  }

  useEffect(() => {
    if (embedded || initializing || !bridge || automaticPreparation.current || !state?.platform.supported ||
        state.platform.os !== 'mac' || state.vm.setupMethod !== 'vendor' || state.vm.state !== 'new') return;
    automaticPreparation.current = true;
    void run('Preparing your mini computer…', () => bridge.createVm());
  }, [embedded, initializing, bridge, state]);

  useEffect(() => {
    if (embedded || initializing || !bridge || automaticEnrollment.current || pending || stopping || error ||
        actionBusy.current || actionCancelled.current || !state?.platform.supported || state.platform.os !== 'windows' ||
        state.vm.state !== 'setup' || state.vm.phase !== 'installing-windows') return;
    automaticEnrollment.current = true;
    void run('Preparing your mini computer…', () => bridge.enrollWindowsVm());
  }, [embedded, initializing, bridge, pending, stopping, error, state]);

  const busy = Boolean(pending || stopping || initializing || state?.vm.configuration?.state === 'bootstrapping' ||
    ['starting', 'recovering'].includes(state?.vm.runtime?.state ?? ''));
  const waitingForWindowsCodex = state?.platform.os === 'windows' && state.vm.configuration?.state === 'waiting-for-codex-installation';
  const choosingBeforeActivation = state?.platform.os === 'windows' && state.providerChoicesEditable === true;
  const editable = state?.configurationAvailable && (state.vm.runtime?.state === 'stopped' || choosingBeforeActivation) && !busy;
  const aiChoicesEditable = editable && state?.vm.selectionLocked !== true;
  const selectedAccountsAvailable = draft.providers.every(provider =>
    state?.detectedAccounts.some(account => account.provider === provider && account.status === 'available'));
  const draftComplete = draft.providers.length === customerLocalProviders.length &&
    draft.primaryProvider !== null && draft.providers.includes(draft.primaryProvider) &&
    PROVIDER_MODELS[draft.primaryProvider].some(model => model.id === draft.model);
  const codexDetection = state?.detectedAccounts.find(account => account.provider === 'codex');
  const guestCodexPreserved = state?.vm.codexAccountCopy === 'copying' || state?.vm.codexAccountCopy === 'ready';
  const models = draft.primaryProvider ? PROVIDER_MODELS[draft.primaryProvider].map(model => model.id) : [];
  const requiresConfigurationSave = state?.requiresConfigurationSave === true;
  const currentStep = state?.vm.state === 'enrolled' ? requiresConfigurationSave ? 1 : state.vm.configuration || state.draft ? 2 : 1 : 0;
  const lastAvailableStep = state?.vm.state === 'enrolled'
    ? state.draft || state.vm.configuration ? 2 : 1 : currentStep;
  const step = selectedStep !== null && selectedStep <= lastAvailableStep
    ? selectedStep : currentStep;
  useEffect(() => {
    if (embedded || initializing || !bridge || state?.vm.pauseReason || step !== 2 || busy || error ||
        !draftComplete || requiresConfigurationSave || automaticActivation.current ||
        actionBusy.current || actionCancelled.current || state?.vm.runtime?.state === 'ready') return;
    automaticActivation.current = true;
    void run('Preparing your mini computer…', () => bridge.activateVm());
  }, [embedded, initializing, bridge, step, busy, error, draftComplete, requiresConfigurationSave, state]);
  const steps = ['Set up your mini computer', 'Name your AI', 'Getting your mini computer ready'];
  const descriptions = ['Give your AI its own mini computer, separate from your personal apps and files.', 'Choose a name for your AI.', ''];
  const centeredProgress=!embedded&&(progressing||step===2&&!error)&&(step===0||step===2);
  const progressLabel=stopping?'Stopping setup…':state?.vm.phase==='installing-windows'?'Installing Windows…':state?.vm.phase||pending||'Preparing your mini computer…';
  if (!embedded && state?.vm.pauseReason === 'host-memory') return <main className="flex min-h-screen items-center justify-center bg-white p-6 text-center text-neutral-950"><div className="space-y-4">
    <h1 className="text-2xl font-semibold">Mini computer paused</h1>
    <p className="text-sm text-neutral-500">Free some memory on your Mac to continue.</p>
    <button type="button" className={primaryButton} disabled={busy || !bridge} onClick={() => bridge && void run('Starting your mini computer…', () => bridge.activateVm())}>Resume</button>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </div></main>;
  // Active setup owns this view. Legacy recovery instructions remain available
  // only when work settles, including an idle login requirement or actual error.
  const loadingOnly = !embedded && !error && state?.vm.configuration?.state !== 'error' &&
    state?.vm.runtime?.state !== 'error' && (busy || state?.vm.state === 'creating' || factoryPending ||
    state?.vm.configuration?.state === 'installed');
  if (loadingOnly) return <main className="flex min-h-screen items-center justify-center bg-white px-6 py-16 text-neutral-950">
    <div className="w-full max-w-md space-y-6 text-center">
      <CustomerProgressRing />
      <h1 className="text-2xl font-semibold">{step === 0 ? 'Setting up your mini computer' : 'Getting your mini computer ready'}</h1>
      <p role="status" className="text-sm leading-6 text-neutral-500">{progressLabel}</p>
      <button className={button} disabled={!bridge || stopping || initializing && !state}
        onClick={() => void stop()}>{stopping ? 'Stopping…' : 'Cancel setup'}</button>
    </div>
  </main>;
  return (
    <main className={embedded ? "text-neutral-950" : "flex min-h-screen items-center justify-center bg-white px-6 py-16 text-neutral-950"}>
      <div className={embedded ? "space-y-4" : "w-full max-w-md space-y-6 text-center"}>
      {!embedded && <header className="space-y-4 text-center">
        {(progressing || initializing || centeredProgress) && <CustomerProgressRing />}
        <h1 className="text-2xl font-semibold">{centeredProgress?(step===0?'Setting up your mini computer':'Getting your mini computer ready'):steps[step]}</h1>
        <p role={centeredProgress?'status':undefined} className="text-sm leading-6 text-neutral-500">{centeredProgress?progressLabel:descriptions[step]}</p>
      </header>}
      {!state && initializing && <p role="status">Getting setup ready…</p>}
      {!state && !initializing && bridge && <button className={primaryButton}
        onClick={() => setLoadAttempt(attempt => attempt + 1)}>Retry setup</button>}
      {embedded && state?.vm.state === 'enrolled' && <CustomerVmControls disabled={busy} />}
      {embedded && state?.vm.state === 'enrolled' && <CustomerVmResourceSettings />}

      <section hidden={embedded || step !== 0} className="space-y-4" aria-label="Mini computer setup">
        <h2 className={embedded ? "text-lg font-semibold" : "sr-only"}>Set up your mini computer</h2>
        {state && !state.platform.supported && <p role="alert">Mini computer setup is unavailable on this computer. Use an Apple silicon Mac or a supported Windows 11 computer.</p>}
        {state?.platform.supported && state.platform.os === 'windows' && state.platform.preparation !== 'ready' && <div className="space-y-3">
          <p>{state.platform.preparation === 'enable-virtualization' ? 'Turn on virtualization in your computer’s startup settings, then reopen Aglit.' : state.platform.preparation === 'restart-windows' ? 'Restart Windows to finish preparing your mini computer, then reopen Aglit.' : 'Turn on Windows Hypervisor Platform in Windows Features. Windows may ask you to restart afterward.'}</p>
          {state.platform.preparation === 'enable-windows-feature' && <button className={button} disabled={busy} onClick={() => bridge && void run('Opening Windows settings…', () => bridge.prepareWindows())}>Open Windows settings</button>}
        </div>}
        {state?.platform.supported && state.platform.os === 'windows' && state.platform.preparation === 'ready' && state.engine !== 'ready' && <div className="space-y-3">
          <p>Install the free mini computer engine. Windows will guide you through its installation.</p>
          <button className={primaryButton} disabled={busy} onClick={() => bridge && void run('Downloading mini computer engine…', () => bridge.installVmEngine())}>Install mini computer engine</button>
        </div>}
        {state?.platform.supported && state.platform.os === 'windows' && state.vm.state === 'new' && <div className="space-y-3">
          <p>Get Windows from Microsoft for your mini computer, then choose the download here. You’ll need a Windows license for it.</p>
          <button className={button} disabled={busy || !bridge} onClick={() => bridge && void run('Opening Microsoft’s Windows download…', () => bridge.openWindowsDownload())}>Get Windows</button>
        </div>}
        {!progressing && (!state || state.vm.state === 'new' || vendorSetup && state.vm.state === 'setup') && <div className="flex justify-center"><button className={primaryButton}
          disabled={!bridge || busy || !state?.platform.supported || (state.platform.os === 'windows' && (state.platform.preparation !== 'ready' || state.engine !== 'ready'))} onClick={() => bridge && void run('Preparing your mini computer…', () => bridge.createVm())}>{vendorSetup && state?.vm.state === 'setup' ? 'Retry setup' : state?.platform.os === 'windows' ? 'Choose downloaded Windows' : 'Set up mini computer'}</button></div>}
        {state?.platform.supported && state.platform.os === 'mac' && !vendorSetup && state.vm.state === 'new' && bridge?.chooseDownloadedFactory && <div className="space-y-2 text-sm text-neutral-600">
          <button className={button} disabled={busy} onClick={() => void run('Checking your download…', async () => {
            const result = await bridge.chooseDownloadedFactory!();
            if (live.current && result.selected) setDownloadedFactorySelected(true);
          })}>Use downloaded mini computer</button>
          {downloadedFactorySelected && <p role="status">Your download is verified. Choose Set up mini computer to continue.</p>}
        </div>}
        {state?.vm.state === 'creating' && !centeredProgress && <p role="status">{state.vm.phase || 'Preparing your mini computer…'}
          {typeof state.vm.downloadedBytes === 'number' ? ` · ${Math.max(0, Math.floor(state.vm.downloadedBytes / 1024 / 1024))} MB downloaded` : ''}</p>}
        {state?.vm.state === 'setup' && factorySetup && <div className="space-y-3">
          {state.vm.factoryCheckpoint === 'interrupted' ? <p role="alert">Setup stopped before it could finish. Your mini computer has been preserved.</p>
            : state.vm.factoryCheckpoint === 'desktop-verified' ? <p role="alert">Your mini computer is saved. Setup needs to reconnect before you can continue.</p>
            : <p role="status">{state.vm.factoryCheckpoint === 'account-enrolled'
              ? 'Your mini computer’s account is ready. Its first desktop sign-in still needs to finish.'
              : 'Preparing your mini computer and its secure connection…'}</p>}
          {state.vm.factoryCheckpoint === 'account-enrolled' && <button className={button} disabled={busy}
            onClick={() => bridge && void run('Opening your mini computer…', () => bridge.openVmSetup())}>Open mini computer</button>}
        </div>}
        {state?.vm.state === 'setup' && vendorSetup && !progressing && <p role="alert">{state.vm.phase || 'Setup was interrupted. Your mini computer is preserved.'}</p>}
        {state?.vm.state === 'setup' && !factorySetup && !vendorSetup && <>
          <p>Follow the welcome screens inside your mini computer, then connect it to Aglit.</p>
          {state.platform.os === 'windows' && state.vm.phase === 'installing-windows' && <p role="status">Windows is installing inside your mini computer. Connect it once the desktop is ready.</p>}
          <button className={button} disabled={busy} onClick={() => bridge && void run('Opening your mini computer…', () => bridge.openVmSetup())}>Open mini computer</button>
          {state.platform.os === 'windows' ? <button className={`${button} ml-3`} disabled={busy} onClick={() => bridge && void run('Connecting mini computer…', () => bridge.enrollWindowsVm())}>Connect mini computer</button> : <button className={`${button} ml-3`} disabled={busy} onClick={() => bridge && void run('Preparing connection…', async () => {
            const result = await bridge.getVmInstructions(); if (live.current) setInstructions(result);
          })}>Show connection steps</button>}
          {state.platform.os !== 'windows' && instructions && <div className="space-y-3">
            <p className="whitespace-pre-wrap text-neutral-600">{instructions.instructions}</p>
            <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg bg-neutral-50 p-3 text-xs"><code>{instructions.command}</code></pre>
            <p className="text-xs text-neutral-600">Paste this command into Terminal inside your mini computer to let Aglit connect securely.</p>
            <label className="block text-sm">Mini computer username<input className="mt-1 block rounded-lg border border-neutral-200 px-3 py-2"
              value={sshUser} onChange={event => setSshUser(event.target.value)} autoComplete="off" /></label>
            <button className={button} disabled={busy || !sshUser.trim()} onClick={() => bridge && void run('Connecting mini computer…', () => bridge.enrollVm({ sshUser: sshUser.trim() }))}>Connect mini computer</button>
          </div>}
        </>}
        {state?.vm.state === 'enrolled' && <p>Your mini computer is connected. Connect your Codex account next.</p>}
        {(factorySetup || vendorSetup) && (state?.vm.state === 'creating' || factoryPending) && <div className="flex justify-center"><button className={button}
          disabled={stopping} onClick={() => void stop()}>{stopping ? 'Stopping…' : 'Cancel setup'}</button></div>}
      </section>
      {state?.vm.state === 'enrolled' && <section hidden={step !== 2} className="space-y-4" aria-label="Preparing your mini computer">
          {embedded && progressing && <div className="space-y-3 text-center"><CustomerProgressRing /><p role="status" className="text-sm text-neutral-500">{progressLabel}</p></div>}
          {waitingForWindowsCodex && <p role="status">Preparing your mini computer…</p>}
          {(!draftComplete || requiresConfigurationSave) && <p role="alert">Review and save your Codex choices in the previous step before finishing setup.</p>}
          {!busy && (error || waitingForWindowsCodex || state.vm.configuration?.state === 'error' || state.vm.runtime?.state === 'error') &&
            <button className={primaryButton} disabled={!draftComplete || requiresConfigurationSave || state.vm.runtime?.state === 'ready'}
              onClick={() => bridge && void run('Preparing your mini computer…', () => bridge.activateVm())}>Try again</button>}
          {(busy || state.vm.runtime?.state !== 'stopped') && <button className={button} disabled={stopping}
            onClick={() => void stop()}>{stopping ? 'Stopping…' : 'Cancel setup'}</button>}
        {state?.vm.configuration?.state === 'waiting-for-login' && <p role="status">Sign in with ChatGPT to continue setup.</p>}
        {!busy && !error && (state?.vm.configuration?.state === 'error' || state?.vm.runtime?.state === 'error') && <p role="alert">
          {state.vm.runtime?.state === 'stopped' ? 'Setup couldn’t finish. Try again.' : 'Setup couldn’t finish. Stop setup, then try again.'}</p>}
      </section>}
      <section hidden={step !== 1} className="space-y-4 text-left" aria-label="Name your AI">
        <h2 className={embedded ? "text-lg font-semibold" : "sr-only"}>Name your AI</h2>
        {requiresConfigurationSave && <p role="status" className="text-sm text-neutral-600">Review your Codex account and model, then choose Continue to update your saved setup.</p>}
        {codexDetection?.status !== 'available' && <div className="space-y-2 text-sm text-neutral-600" role="status">
          <p>{codexDetection?.status === 'unavailable' ? 'Aglit couldn’t use the default Codex login on this computer.' : 'No Codex login was detected on this computer.'}</p>

        </div>}
        <details open={codexDetection?.status !== 'available'} className="text-sm text-neutral-600"><summary className="cursor-pointer">{codexDetection?.status === 'available' ? 'Sign-in options' : 'Connect your account'}</summary>
        {bridge?.connectProvider && <div className="mt-3 space-y-3">
          {guestCodexPreserved && <p role="status">Your mini computer keeps its original Codex login. Its account copy has already started, so signing in here is unavailable.</p>}
          <button className={primaryButton} disabled={busy || !editable || guestCodexPreserved} onClick={() => void run('Signing in to Codex…', async () => {
            await bridge.connectProvider!({ provider: 'codex', source: 'new-login' });
            if (live.current) setDraft(current => ({ ...current, providers: [...customerLocalProviders], primaryProvider: 'codex',
              model: current.primaryProvider === 'codex' && PROVIDER_MODELS.codex.some(model => model.id === current.model)
                ? current.model : getDefaultModel('codex')?.id ?? null }));
          })}>Sign in with ChatGPT</button>
        </div>}
        <button className={button} disabled={!bridge || busy} onClick={() => bridge && void run('Detecting Codex…', () => bridge.detectAccounts())}>Detect Codex again</button>
        </details>
        <fieldset disabled={!editable} className="space-y-4">
          {providers.map(provider => {
            const detected = state?.detectedAccounts.find(account => account.provider === provider.id);
            return <label key={provider.id} className="flex items-center gap-3 text-sm">
              <input type="checkbox" checked={draft.providers.includes(provider.id)} disabled={!aiChoicesEditable || (!draft.providers.includes(provider.id) && detected?.status !== 'available')}
                onChange={event => setDraft(current => {
                  const selected = event.target.checked ? [...current.providers, provider.id] : current.providers.filter(id => id !== provider.id);
                  const primaryProvider = current.primaryProvider && selected.includes(current.primaryProvider) ? current.primaryProvider : selected[0] ?? null;
                  return { ...current, providers: selected, primaryProvider,
                    model: primaryProvider === current.primaryProvider ? current.model : primaryProvider ? getDefaultModel(primaryProvider)?.id ?? null : null };
                })} />
              {detected?.status === 'available' ? 'Use your existing Codex login' : detected?.status === 'unavailable' ? 'Codex login unavailable' : 'Sign in to Codex to continue'}
            </label>;
          })}
          <label className="block text-sm">Name your AI<input className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
            value={draft.employeeName} placeholder={customerDefaultEmployeeName} maxLength={100} onChange={event => setDraft({ ...draft, employeeName: event.target.value })} /></label>
          <details><summary className="cursor-pointer text-sm text-neutral-600">Customize your AI</summary><div className="mt-3 space-y-4">
          <label className="block text-sm">Model<select className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
            disabled={!aiChoicesEditable}
            value={draft.model ?? ''} onChange={event => setDraft({ ...draft, model: event.target.value || null })}>
            {!draft.primaryProvider && <option value="">Connect Codex first</option>}{models.map(model => <option key={model} value={model}>{model}</option>)}
          </select></label>
          <label className="block text-sm">Instructions<textarea className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
            rows={4} maxLength={16000} value={draft.systemPrompt} onChange={event => setDraft({ ...draft, systemPrompt: event.target.value })} /></label>
          </div></details>
          {!selectedAccountsAvailable && <p role="alert" className="text-sm text-neutral-600">Your Codex login is no longer available. Sign in or detect Codex again to continue.</p>}
          <div className="flex justify-center"><button className={primaryButton} disabled={!draftComplete || !selectedAccountsAvailable} onClick={() => bridge && void run('Getting your mini computer ready…', async () => {
            await bridge.saveConfiguration({ ...draft, employeeName: draft.employeeName.trim() || customerDefaultEmployeeName });
            if (live.current) setSelectedStep(2);
            await bridge.activateVm();
          })}>Continue</button></div>
        </fieldset>
        {state?.vm.selectionLocked && <p className="text-xs text-neutral-600">Your Codex account and model are saved. Stop setup to edit the name or instructions.</p>}
        {state && !editable && !busy && <p className="text-xs text-neutral-600">Stop setup before changing your Codex account.</p>}
      </section>
      {step === 1 && !busy && <button type="button" className="text-sm text-neutral-500 hover:text-neutral-950" disabled={busy} onClick={() => setSelectedStep(step - 1)}>Back</button>}
      {pending && !stopping && !centeredProgress && <p role="status">{pending}</p>}
      {pending === 'Signing in to Codex…' && !stopping && <button className={button} onClick={() => void stop()}>Cancel sign-in</button>}
      {stopping && !centeredProgress && <p role="status">Stopping setup…</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </div>
    </main>
  );
}
