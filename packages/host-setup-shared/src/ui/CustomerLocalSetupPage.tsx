import { CustomerVmControls } from './CustomerVmControls';
import { CustomerVmResourceSettings } from './CustomerVmResourceSettings';
import { useEffect, useRef, useState } from 'react';
import { PROVIDER_MODELS, getDefaultModel } from '@aglit-ai/types';
import { customerLocalProviders } from '../contracts/customer-local-setup-contract';
import { getCustomerLocalSetupBridge, type CustomerLocalDraft, type CustomerLocalSetupState } from './customerSetupBridge';
import { customerSetupFailureMessage } from './customerSetupFailureMessage';
import { computerSetupTerms } from '../contracts/customer-computer-setup';

const providers = customerLocalProviders.map(id => ({ id, label: 'ChatGPT / Codex' }));
const initialDraft: CustomerLocalDraft = { employeeName: 'My AI', providers: [],
  primaryProvider: null, model: null, systemPrompt: '' };
const buttonLayout = 'min-h-11 rounded-lg border border-neutral-200 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950 disabled:cursor-not-allowed disabled:opacity-40';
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
  const [termsAccepted, setTermsAccepted] = useState(false);
  const terms = state?.platform.os === 'windows' ? computerSetupTerms.windows : computerSetupTerms.mac;
  useEffect(() => setTermsAccepted(false), [state?.platform.os]);
  const live = useRef(true);
  const actionBusy = useRef(false);
  const stopBusy = useRef(false);
  const actionCancelled = useRef(false);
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
      setInitializing(false);
      if (current.draft) setDraft(current.draft);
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

  const busy = Boolean(pending || stopping || initializing);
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
  const currentStep = state?.vm.state === 'enrolled' ? requiresConfigurationSave ? 1 : state.vm.configuration ? 2 : 1 : 0;
  const lastAvailableStep = state?.vm.state === 'enrolled'
    ? state.draft || state.vm.configuration ? 2 : 1 : currentStep;
  const step = selectedStep !== null && selectedStep <= lastAvailableStep
    ? selectedStep : currentStep;
  const steps = ['Create a mini computer', 'Connect Codex', 'Start working'];
  const descriptions = ['A separate space for your AI, with its own apps and files.', 'Choose the ChatGPT account your AI will use.', 'We’ll get Aglit and your browser ready inside your mini computer.'];
  return (
    <main className={embedded ? "text-neutral-950" : "min-h-screen bg-[#f5f7fa] px-5 py-8 text-[#182230] sm:px-8 md:flex md:items-center md:justify-center"}>
      <div className={embedded ? "" : "mx-auto w-full max-w-[920px] overflow-hidden rounded-2xl border border-[#e4e7ec] bg-white md:grid md:min-h-[560px] md:grid-cols-[230px_1fr]"}>
      {!embedded && <aside className="border-b border-[#e4e7ec] bg-[#fafbfc] px-6 py-6 md:border-b-0 md:border-r md:px-7 md:py-9">
        <div className="flex items-center gap-2.5 text-xl font-semibold tracking-tight"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-neutral-950" />Aglit</div>
        <nav aria-label="Computer setup progress" className="mt-7 flex gap-3 md:mt-12 md:flex-col md:gap-6">
          {steps.map((label, index) => <button key={label} type="button" aria-current={index === step ? 'step' : undefined}
            disabled={busy || index > lastAvailableStep} onClick={() => setSelectedStep(index)}
            className={`flex flex-1 items-start gap-3 rounded-md text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950 md:flex-none ${index === step ? 'font-semibold text-[#182230]' : 'text-[#667085]'}`}>
            <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${index === step ? 'border-neutral-950 bg-neutral-950 text-white' : index < currentStep ? 'border-[#98a2b3] text-[#344054]' : 'border-[#d0d5dd] text-[#98a2b3]'}`}>{index < currentStep ? '✓' : index + 1}</span>
            <span className="pt-0.5">{label}</span>
          </button>)}
        </nav>
        <div className="mt-16 hidden text-sm leading-6 text-[#667085] md:block">
          <svg aria-hidden="true" viewBox="0 0 170 110" className="mb-5 h-28 w-40 fill-none stroke-[#667085]" strokeWidth="1.5"><rect x="16" y="11" width="132" height="80" rx="8" /><path d="M16 73h132M67 91v12m28-12v12m-40 0h52" /><rect x="29" y="24" width="30" height="9" rx="2" /><path d="M29 44h72m-72 9h96m-96 9h57" /><circle cx="137" cy="82" r="1.5" /></svg>
          <p>Its own computer.<br />Your files stay separate.</p>
        </div>
      </aside>}
      <div className={embedded ? "space-y-4" : "space-y-6 px-6 py-8 sm:px-10 md:py-10"}>
      {!embedded && <header className="space-y-3 text-left">
        <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.025em]">{steps[step]}</h1>
        <p className="max-w-[48ch] text-sm leading-6 text-[#667085]">{descriptions[step]}</p>
      </header>}
      {!state && initializing && <p role="status">Getting setup ready…</p>}
      {!state && !initializing && bridge && <button className={primaryButton}
        onClick={() => setLoadAttempt(attempt => attempt + 1)}>Retry setup</button>}
      {state?.vm.state === 'enrolled' && <CustomerVmControls disabled={busy} />}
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
          <p className="text-sm leading-6 text-[#475467]">We’ll download Windows from Microsoft and prepare your mini computer. Each one needs a valid Windows license.</p>
        </div>}
        {(state?.vm.state === 'new' || vendorSetup && state?.vm.state === 'setup') && <div className="space-y-3">
          <div className="space-y-4 border-y border-[#e4e7ec] py-5 text-sm text-[#475467]">
            <p className="font-medium text-[#182230]">Software license terms</p>
            <ul className="list-disc space-y-1 pl-5">{terms.documents.map(document => <li key={document.id}>
              <a className="underline" href={document.url} target="_blank" rel="noreferrer" onClick={event => {
                if (bridge?.openSetupTerms) { event.preventDefault(); void run('Opening license terms…', () => bridge.openSetupTerms!({ term: document.id })); }
              }}>{document.label}</a>
            </li>)}</ul>
            <label className="flex min-h-11 cursor-pointer items-start gap-3 leading-6"><input type="checkbox" checked={termsAccepted} disabled={busy} onChange={event => setTermsAccepted(event.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-neutral-950" />
              <span>I accept these software license terms for this mini computer.</span></label>
          </div>
          <button className={`${primaryButton} w-full`}
            disabled={!termsAccepted || !bridge || busy || !state?.platform.supported || (state.platform.os === 'windows' && (state.platform.preparation !== 'ready' || state.engine !== 'ready'))}
            onClick={() => bridge && void run('Preparing your mini computer…', () => bridge.createVm({ accepted: true, termsVersion: terms.version, media: 'automatic' }))}>
            {vendorSetup && state?.vm.state === 'setup' ? 'Retry setup' : 'Set up mini computer'}</button>
          {state?.platform.os === 'windows' && <details className="space-y-3 pt-1 text-sm text-[#667085]">
            <summary className="cursor-pointer rounded-sm py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">Use a Windows download you already have</summary>
            <p>If Microsoft asks you to download in your browser, choose that ISO file here.</p>
            <button className={button} disabled={busy || !bridge} onClick={() => bridge && void run('Opening Microsoft’s Windows download…', () => bridge.openWindowsDownload())}>Open Microsoft download</button>{' '}
            <button className={button} disabled={busy || !termsAccepted || !bridge || !state.platform.supported || state.engine !== 'ready' || state.platform.preparation !== 'ready'} onClick={() => bridge && void run('Checking your Windows download…', () => bridge.createVm({ accepted: true, termsVersion: terms.version, media: 'downloaded' }))}>Use downloaded Windows</button>
          </details>}
        </div>}
        {state?.platform.supported && state.platform.os === 'mac' && !vendorSetup && state.vm.state === 'new' && bridge?.chooseDownloadedFactory && <div className="space-y-2 text-sm text-neutral-600">
          <button className={button} disabled={busy} onClick={() => void run('Checking your download…', async () => {
            const result = await bridge.chooseDownloadedFactory!();
            if (live.current && result.selected) setDownloadedFactorySelected(true);
          })}>Use downloaded mini computer</button>
          {downloadedFactorySelected && <p role="status">Your download is verified. Choose Set up mini computer to continue.</p>}
        </div>}
        {state?.vm.state === 'creating' && <p role="status">{state.vm.phase || 'Preparing your mini computer…'}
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
        {state?.vm.state === 'setup' && vendorSetup && <p role="alert">{state.vm.phase || 'Setup was interrupted. Your mini computer is preserved.'}</p>}
        {state?.vm.state === 'setup' && !factorySetup && !vendorSetup && <>
          {state.platform.os !== 'windows' && <p>Follow the welcome screens inside your mini computer, then connect it to Aglit.</p>}
          {state.platform.os === 'windows' && <p role="status">{state.vm.phase === 'windows-installation-stopped' ? 'Your mini computer is stopped. Open it to continue Windows setup.' : 'Getting your mini computer ready. Windows setup runs inside it.'}</p>}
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
        {(factorySetup || vendorSetup) && (state?.vm.state === 'creating' || factoryPending) && <button className={button}
          disabled={stopping} onClick={() => void stop()}>{stopping ? 'Stopping…' : 'Stop setup'}</button>}
      </section>
      {state?.vm.state === 'enrolled' && <section hidden={step !== 2} className="space-y-4" aria-label="Finish setup">
          <h2 className={embedded ? "text-lg font-semibold" : "sr-only"}>Finish setup</h2>
          {waitingForWindowsCodex ? <div className="space-y-3">
            <p role="status">Finish installing Codex inside your mini computer.</p>
            <ol className="list-decimal space-y-2 pl-5 text-sm text-neutral-600">
              <li>Switch to your mini computer’s window. Open the Microsoft Store there and install Codex.</li>
              <li>Open Codex, turn on Computer Use, and follow its Chrome setup. Approve the access it requests inside the mini computer.</li>
              <li>Leave the mini computer open, return here, and choose Retry setup.</li>
            </ol>
            {state.vm.runtime?.state === 'stopped' && <button className={button} disabled={busy} onClick={() => bridge && void run('Opening your mini computer…', () => bridge.openVmSetup())}>Open mini computer</button>}
          </div> : <p>Aglit will install the apps your AI needs inside your mini computer.</p>}
          {(!draftComplete || requiresConfigurationSave) && <p role="alert">Review and save your Codex choices in the previous step before finishing setup.</p>}
          <button className={primaryButton} disabled={busy || !draftComplete || requiresConfigurationSave || state.vm.runtime?.state === 'ready'}
            onClick={() => bridge && void run('Setting up apps…', () => bridge.activateVm())}>{waitingForWindowsCodex ? 'Retry setup' : 'Finish setup'}</button>
          {state.vm.runtime?.state !== 'stopped' && <button className={`${button} ml-3`} disabled={stopping}
            onClick={() => void stop()}>{stopping ? 'Stopping…' : 'Stop setup'}</button>}
        {state?.vm.configuration?.state === 'installed' && <div className="space-y-3">
          <p role="status">Apps are installed. Finish browser access inside your mini computer.</p>
          {state.vm.guidedSteps?.length ? <ol className="list-decimal space-y-2 pl-5 text-sm text-neutral-600">
            {state.vm.guidedSteps.map((instruction, index) => <li key={index}>{instruction}</li>)}
          </ol> : <p className="text-sm text-neutral-600">Open your mini computer to review the native app’s remaining setup steps. Permissions apply inside the mini computer.</p>}
          {state.vm.nativeValidation?.state === 'validated' ? <p role="status">Browser access checked. Your AI opened a page inside your mini computer.</p>
            : state.vm.nativeValidation?.state === 'validating' ? <p role="status">Your AI is checking browser access. Follow any approval prompts inside your mini computer.</p>
            : state.vm.nativeValidation?.reason === 'choose-one-chat' ? <p role="status">Keep one AI chat open for this check, then try again.</p>
            : state.vm.nativeValidation?.reason === 'browser-action-rejected' ? <p role="status">Browser access could not be checked. Finish its setup inside your mini computer, then try again.</p>
            : <p className="text-sm text-neutral-600">Start a chat with your AI inside your mini computer, then check browser access here.</p>}
          <button className={button} disabled={busy || state.vm.nativeValidation?.state === 'validating' || !state.vm.configuration?.agentId}
            onClick={() => bridge && void run('Checking browser access…', () => bridge.checkNativeSetup())}>Check again</button>
          <p className="text-sm text-neutral-600">{state.platform.os === 'windows' ? 'Install or open Codex from the Microsoft Store inside your mini computer' : 'Open Codex inside your mini computer'}, turn on Computer Use, and follow its Chrome setup. Approve the access it requests inside the mini computer.</p>
          <button className={button} disabled={busy} onClick={() => bridge && void run('Opening your mini computer…', () => bridge.openVmSetup())}>Open mini computer</button>
        </div>}
        {state?.vm.configuration?.state === 'bootstrapping' && <p role="status">Getting your AI and browser ready…</p>}
        {state?.vm.configuration?.state === 'waiting-for-login' && <p role="status">Finish signing in to your AI provider inside your mini computer.</p>}
        {state?.vm.configuration?.state === 'ready' && <p role="status">Your AI settings are saved. Open your mini computer to get started.</p>}
        {(state?.vm.configuration?.state === 'error' || state?.vm.runtime?.state === 'error') && <p role="alert">
          {state.vm.runtime?.state === 'stopped' ? 'Setup couldn’t finish. Try again.' : 'Setup couldn’t finish. Stop setup, then try again.'}</p>}
      </section>}
      <section hidden={step !== 1} className="space-y-4" aria-label="Connect Codex">
        <h2 className={embedded ? "text-lg font-semibold" : "sr-only"}>Connect Codex</h2>
        <p className="text-sm text-neutral-600">Use your ChatGPT / Codex account for your AI and browser control inside your mini computer.</p>
        {requiresConfigurationSave && <p role="status" className="text-sm text-neutral-600">Review your Codex account and model, then choose Continue to update your saved setup.</p>}
        {codexDetection?.status !== 'available' && <div className="space-y-2 text-sm text-neutral-600" role="status">
          <p>{codexDetection?.status === 'unavailable' ? 'Aglit couldn’t use the default Codex login on this computer.' : 'No Codex login was detected on this computer.'}</p>
          {state?.platform.os !== 'mac' && <p>Open Codex on this computer and sign in with ChatGPT, then return here and choose Detect Codex again.</p>}
          <p>If you already signed in on this computer, Aglit can reuse the default Codex login. Custom login locations and API keys aren’t supported.</p>
        </div>}
        {state?.platform.os === 'mac' && bridge?.connectProvider && <div className="space-y-2 text-sm text-neutral-600">
          <p>Before the first account copy, sign in with ChatGPT to connect Codex or repair a login for setup. Finish the OpenAI sign-in in your browser. The official Codex app must be installed in Applications on this computer.</p>
          <p>A new sign-in here does not replace a login already copied into a mini computer.</p>
          {guestCodexPreserved && <p role="status">Your mini computer keeps its original Codex login. Its account copy has already started, so signing in here is unavailable.</p>}
          <button className={primaryButton} disabled={busy || !editable || guestCodexPreserved} onClick={() => void run('Signing in to Codex…', async () => {
            await bridge.connectProvider!({ provider: 'codex', source: 'new-login' });
            if (live.current) setDraft(current => ({ ...current, providers: [...customerLocalProviders], primaryProvider: 'codex',
              model: current.primaryProvider === 'codex' && PROVIDER_MODELS.codex.some(model => model.id === current.model)
                ? current.model : getDefaultModel('codex')?.id ?? null }));
          })}>Sign in with ChatGPT</button>
        </div>}
        <button className={button} disabled={!bridge || busy} onClick={() => bridge && void run('Detecting Codex…', () => bridge.detectAccounts())}>Detect Codex again</button>
        <p className="text-sm text-neutral-600">Aglit asks before copying your selected login over the mini computer’s secure connection. You’ll approve browser access inside the mini computer.</p>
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
              {provider.label} · {detected?.status === 'available' ? 'Detected' : detected?.status === 'unavailable' ? 'Detection unavailable' : 'Not detected'}
            </label>;
          })}
          <label className="block text-sm">Name your AI<input className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2"
            value={draft.employeeName} maxLength={100} onChange={event => setDraft({ ...draft, employeeName: event.target.value })} /></label>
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
          <button className={primaryButton} disabled={!draft.employeeName.trim() || !draftComplete || !selectedAccountsAvailable} onClick={() => bridge && void run('Saving your choices…', async () => {
            await bridge.saveConfiguration({ ...draft, employeeName: draft.employeeName.trim() });
            if (live.current) setSelectedStep(2);
          })}>Continue</button>
        </fieldset>
        {state?.vm.selectionLocked && <p className="text-xs text-neutral-600">Your Codex account and model are saved. Stop setup to edit the name or instructions.</p>}
        {state && !editable && !busy && <p className="text-xs text-neutral-600">Stop setup before changing your Codex account.</p>}
      </section>
      {(state?.vm.configuration?.state === 'ready' || state?.vm.configuration?.state === 'installed') && <section hidden={step !== 2} className="space-y-3 rounded-xl border border-neutral-200 bg-white p-5">
        <h2 className="text-lg font-semibold">Use Aglit from anywhere <span className="font-normal text-neutral-500">(optional)</span></h2>
        <p className="text-sm text-neutral-600">Sign in to see your other devices and set up Anywhere Access. You can keep using this mini computer without an Aglit account.</p>
        <button className={button} disabled={busy || !bridge} onClick={() => bridge && void run('Opening my devices…', () => bridge.openDevices())}>
          {state.signedInAccount ? 'Open my devices' : 'Sign in to Aglit / open my devices'}
        </button>
      </section>}
      {step > 0 && <button type="button" className="text-sm text-neutral-500 hover:text-neutral-950" disabled={busy} onClick={() => setSelectedStep(step - 1)}>Back</button>}
      {pending && !stopping && <div role="status" className="flex items-center gap-3 text-sm text-slate-600"><span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-slate-200 border-t-slate-800 motion-reduce:animate-none" />{pending}</div>}
      {pending && !stopping && state?.platform.os === 'windows' && ['new', 'creating', 'setup'].includes(state.vm.state) && <button className={button} onClick={() => void stop()}>Cancel setup</button>}
      {pending === 'Signing in to Codex…' && !stopping && <button className={button} onClick={() => void stop()}>Cancel sign-in</button>}
      {stopping && <p role="status">Stopping setup…</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </div>
      </div>
    </main>
  );
}
