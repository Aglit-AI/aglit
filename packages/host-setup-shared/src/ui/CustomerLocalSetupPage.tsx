import { CUSTOMER_HOST_CONSOLE_ORIGIN } from '../contracts/customer-host-console';
import { selectedAccountModel } from '../contracts/provider-selection';
import { CustomerProviderModelSelection } from './CustomerProviderModelSelection';
import { createCustomerEmployeeName } from '../contracts/customer-employee-name';
import { ComputerSetupAdvancedSettings } from './ComputerSetupAdvancedSettings';
import { parseComputerSetupResources, type ComputerSetupResources } from '../contracts/customer-computer-resources';
import { CustomerSetupNameInput, customerSetupButtonLayout, customerProviderLabels as providerLabels } from './CustomerSetupFields';
import { CustomerProgressRing } from './CustomerProgressRing';
import { CustomerSetupStateHeader } from './CustomerSetupStateHeader';
import { CustomerWindowsSetupProgress, customerWindowsSetupPhaseLabel } from './CustomerWindowsSetupProgress';
import { CustomerVmControls } from './CustomerVmControls';
import { CustomerVmResourceSettings } from './CustomerVmResourceSettings';
import { useEffect, useRef, useState } from 'react';
import { canOpenCustomerHostProduct, customerDefaultEmployeeName, customerWindowsLocalProviders, customerMacLocalProviders, type CustomerLocalProvider } from '../contracts/customer-local-setup-contract';
import { getCustomerLocalSetupBridge, type CustomerLocalDraft, type CustomerLocalSetupState } from './customerSetupBridge';
import { customerSetupFailureDetails, type CustomerSetupFailureDetails } from './customerSetupFailureMessage';
import { computerSetupTerms } from '../contracts/customer-computer-setup';
import { customerOAuthDeviceOnlyProviders, customerOAuthUnsupportedProviders, type CustomerModelAccountView, type CustomerOAuthProvider } from '../contracts/customer-oauth-account';

const initialDraft: CustomerLocalDraft = { employeeName: '', providers: [],
  primaryProvider: null, model: null, systemPrompt: '' };
const buttonLayout = customerSetupButtonLayout;
const button = `${buttonLayout} bg-white text-neutral-950 hover:bg-neutral-50`;
const primaryButton = `${buttonLayout} border-neutral-950 bg-neutral-950 text-white hover:border-neutral-800 hover:bg-neutral-800`;
const oauthLabels: Record<CustomerOAuthProvider, string> = { grok: 'Grok', muse: 'Muse', antigravity: 'Antigravity', claude: 'Claude' };

function SetupFailureAlert({ failure, recovery, className = 'text-sm text-red-700' }: { failure: CustomerSetupFailureDetails; recovery?: string; className?: string }) {
  return <div role="alert" className={className}>
    <p>{failure.message}</p>
    {recovery && <p className="mt-2">{recovery}</p>}
  </div>;
}

/** Advisory detail shown only after native admission reports a host storage failure. */
const HOST_FREE_GB_NEEDED = 20;
export function CustomerLocalSetupPage({ embedded = false, accountsOnly = false }: { embedded?: boolean; accountsOnly?: boolean } = {}) {
  const bridge = getCustomerLocalSetupBridge();
  const [state, setState] = useState<CustomerLocalSetupState | null>(null);
  const [draft, setDraft] = useState<CustomerLocalDraft>(initialDraft);
  const newEmployeeName = useRef<string | null>(null);
  const [savedAccountDraft, setSavedAccountDraft] = useState<string | null>(null);
  const checkProviderAccounts = embedded || accountsOnly || state?.vm.state === 'enrolled';
  const [grokConnecting,setGrokConnecting]=useState(false);
  const [grokCode,setGrokCode]=useState('');
  const [grokSubmitting,setGrokSubmitting]=useState(false);
  const [oauthAccounts, setOAuthAccounts] = useState<Partial<Record<CustomerLocalProvider, CustomerModelAccountView>>>({});
  const defaultModelFor = (provider: CustomerLocalProvider | null) => provider ? selectedAccountModel(oauthAccounts[provider]) : null;
  const providers = (state?.platform.os === 'mac' ? customerMacLocalProviders : customerWindowsLocalProviders).map(id => ({ id, label: providerLabels[id] }));
  const [pending, setPending] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<CustomerSetupFailureDetails | null>(null);
  const [instructions, setInstructions] = useState<{ command: string; instructions: string } | null>(null);
  const [sshUser, setSshUser] = useState('');
  const [selectedStep, setSelectedStep] = useState<number | null>(embedded ? 1 : null);
  const [initializing, setInitializing] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [downloadedFactorySelected, setDownloadedFactorySelected] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [creationResources, setCreationResources] = useState<ComputerSetupResources | null>(null);
  const creationAllocation = creationResources ?? state?.resourceOffer?.defaults;
  const recoveringWindowsCreation = state?.platform.os === 'windows' && state.vm.state === 'setup' && state.vm.creationRetryAvailable === true;
  // The license terms were accepted when this saved mini computer was created.
  // Resuming it reuses that acceptance (Windows re-checks its saved receipt), so
  // an interrupted setup continues headless instead of asking again.
  const resumingSavedComputer = Boolean(state?.vm.vmId && state.vm.state !== 'new' && (state.vm.creationRetryAvailable ||
    state.platform.os === 'mac' && state.vm.setupMethod === 'vendor' && state.vm.state === 'setup'));
  const automaticResume = useRef(false);
  const allocationValid = recoveringWindowsCreation || (() => { try { if(creationAllocation) parseComputerSetupResources(creationAllocation,state?.resourceOffer); return true; } catch { return false; } })();
  const creationInput = (media: 'automatic' | 'downloaded') => ({ accepted: true as const, termsVersion: terms.version, media, ...(!recoveringWindowsCreation && creationAllocation ? { resources: creationAllocation } : {}) });
  const terms = state?.setupTerms ?? (state?.platform.os === 'windows' ? computerSetupTerms.windows :
    state?.platform.supported && state.platform.vmEngine === 'apple-virtualization' ? computerSetupTerms.macStore : computerSetupTerms.mac);
  useEffect(() => setTermsAccepted(false), [terms.version]);
  const live = useRef(true);
  const actionBusy = useRef(false);
  const stopBusy = useRef(false);
  const actionCancelled = useRef(false);
  const automaticActivation = useRef(false);
  const automaticOpen = useRef(false);
  const automaticEnrollment = useRef(false);
  useEffect(() => setSelectedStep(embedded ? 1 : null), [state?.vm.state, embedded]);

  async function readState(shouldApply = () => live.current) {
    if (!bridge) throw new Error('Local setup unavailable');
    const result = await bridge.getState();
    if (result.localSetupAvailable !== true) throw new Error('Local setup unavailable');
    if (shouldApply()) {
      setState(result);
      setOAuthAccounts(Object.fromEntries((result.modelAccounts ?? []).map(account => [account.provider, account])));
      if (!result.vm.selectionLocked) setDraft(current => {
        const account = result.modelAccounts?.find(account => account.provider === current.primaryProvider);
        return account?.status === 'connected' && !account.models.some(model => model.id === current.model)
          ? { ...current, model: selectedAccountModel(account, current.model) } : current;
      });
    }
    return result;
  }

  useEffect(() => {
    live.current = true;
    if (!bridge) { setInitializing(false); setError(customerSetupFailureDetails(new Error('Local setup is unavailable. Open the installed Aglit app.'))); return; }
    let cancelled = false;
    setInitializing(true);
    setError(null);
    void (async () => {
      let current: CustomerLocalSetupState;
      try { current = await readState(() => !cancelled && live.current); }
      catch {
        if (!cancelled) setError(customerSetupFailureDetails(new Error('Aglit couldn’t load setup. Try again.')));
        return;
      }
      if (cancelled) return;
      if (current.draft) setDraft(current.draft);
      else {
        newEmployeeName.current ??= createCustomerEmployeeName();
        const employeeName = newEmployeeName.current;
        setDraft(draft => draft.employeeName ? draft : { ...draft, employeeName });
      }
      if (!checkProviderAccounts || current.vm.manuallyStopped === true) return;
      // A configured computer keeps its guest account; host detection is for new setup.
      if(current.vm.selectionLocked && current.vm.configuration?.employeeId)return;
      if (current.vm.configuration?.state === 'bootstrapping' ||
          ['starting', 'recovering'].includes(current.vm.runtime?.state ?? '')) return;
      await bridge.detectAccounts();
      const detected = await readState(() => !cancelled && live.current);
      if (cancelled || detected.draft) return;
      const available = detected.detectedAccounts.filter(account => account.status === 'available').map(account => account.provider);
      setDraft(current => {
        const primaryProvider = current.primaryProvider && available.includes(current.primaryProvider) ? current.primaryProvider : available[0] ?? null;
        const account = detected.modelAccounts?.find(account => account.provider === primaryProvider);
        const preferredModel = selectedAccountModel(account);
        return { ...current, providers: available, primaryProvider,
          model: primaryProvider ? (current.primaryProvider === primaryProvider ? current.model : null) ?? preferredModel : null };
      });
    })().catch(() => {
      if (!cancelled) setError(customerSetupFailureDetails(new Error('We couldn’t check your AI accounts. You can still set up your mini computer and check again later.')));
    }).finally(() => { if (!cancelled) setInitializing(false); });
    return () => { cancelled = true; live.current = false; };
  }, [bridge, loadAttempt, checkProviderAccounts]);

  const factorySetup = state?.platform.os === 'mac' && state.vm.setupMethod === 'factory';
  const vendorSetup = state?.platform.os === 'mac' && state.vm.setupMethod === 'vendor';
  const factoryPending = factorySetup && state?.vm.state === 'setup' &&
    ['preparing', 'account-enrolled'].includes(state.vm.factoryCheckpoint ?? '');
  const progressing = Boolean(pending || stopping || state?.vm.state === 'creating' && !state.vm.creationRetryAvailable || factoryPending ||
    ['starting', 'recovering'].includes(state?.vm.runtime?.state ?? '') ||
    ['installed', 'bootstrapping', 'waiting-for-login'].includes(state?.vm.configuration?.state ?? ''));
  useEffect(() => {
    if (!bridge || !progressing) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try { if (!cancelled) await readState(); }
      catch { if (!cancelled && live.current && !stopBusy.current && !(actionBusy.current && actionCancelled.current)) setError(customerSetupFailureDetails(new Error('Progress could not be refreshed. Reopen local setup to reconnect.'))); }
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
      if (live.current && !actionCancelled.current) {const detail=customerSetupFailureDetails(failure);setError(detail.code==='SETUP_PROVIDER_CONNECTION_CANCELLED'?null:detail);}
    } finally {
      if (live.current) {
        try { await readState(); }
        catch { if (!failed && !actionCancelled.current) setError(customerSetupFailureDetails(new Error('Progress could not be refreshed. Reopen local setup to reconnect.'))); }
      }
      actionBusy.current = false;
      if (live.current) setPending(null);
    }
  }
  async function stop() {
    if (!bridge || stopBusy.current) return;
    stopBusy.current = true; actionCancelled.current = true;
    setStopping(true); setError(null);
    try { await bridge.stopVm(); }
    catch { if (live.current) setError(customerSetupFailureDetails(new Error('Your mini computer could not stop. Reopen setup and try again.'))); }
    finally {
      if (live.current) {
        try { await readState(); } catch { /* Preserve the stop error. */ }
        setStopping(false);
      }
      stopBusy.current = false;
    }
  }


  useEffect(() => {
    if (embedded || initializing || !bridge || automaticEnrollment.current || pending || stopping || error ||
        actionBusy.current || actionCancelled.current || !state?.platform.supported || state.platform.os !== 'windows' ||
        state.vm.state !== 'setup' || state.vm.phase !== 'installing-windows') return;
    automaticEnrollment.current = true;
    void run('Preparing your mini computer…', () => bridge.enrollWindowsVm());
  }, [embedded, initializing, bridge, pending, stopping, error, state]);

  useEffect(() => {
    if (embedded || accountsOnly || initializing || !bridge || automaticResume.current || pending || stopping || error ||
        actionBusy.current || actionCancelled.current || !resumingSavedComputer || !state?.platform.supported ||
        state.vm.manuallyStopped === true || (state.vm.runtime?.state ?? 'stopped') !== 'stopped' ||
        (state.platform.os === 'windows' && (state.platform.preparation !== 'ready' || state.engine !== 'ready'))) return;
    automaticResume.current = true;
    void run('Resuming your mini computer…', () => bridge.createVm(creationInput('automatic')));
  }, [embedded, accountsOnly, initializing, bridge, pending, stopping, error, resumingSavedComputer, state]);

  const busy = Boolean(pending || stopping || initializing || state?.vm.configuration?.state === 'bootstrapping' ||
    ['starting', 'recovering'].includes(state?.vm.runtime?.state ?? ''));
  const waitingForWindowsCodex = state?.platform.os === 'windows' && state.vm.configuration?.state === 'waiting-for-codex-installation';
  const choosingBeforeActivation = state?.platform.os === 'windows' && state.providerChoicesEditable === true;
  const editable = state?.configurationAvailable && (state.vm.runtime?.state === 'stopped' || choosingBeforeActivation) && !busy;
  const aiChoicesEditable = editable && state?.vm.selectionLocked !== true;
  // The team account pool is an explicit choice offered only with a team grant.
  const pool = state?.accountPool ?? null;
  const usingPool = draft.modelSource === 'account-pool' && pool !== null;
  const withoutPool = ({ modelSource: _unused, ...rest }: CustomerLocalDraft): CustomerLocalDraft => rest;
  const selectedAccountsAvailable = usingPool || draft.providers.every(provider =>
    state?.detectedAccounts.some(account => account.provider === provider && account.status === 'available'));
  const providerUnsupported = (provider: CustomerLocalProvider | null) => customerOAuthUnsupportedProviders.some(value => value === provider);
  const providerDeviceOnly = (provider: CustomerLocalProvider | null) => customerOAuthDeviceOnlyProviders.some(value => value === provider);
  const modelsFor = (provider: CustomerLocalProvider | null) => providerUnsupported(provider) ? [] : provider && oauthAccounts[provider]?.status === 'connected' ? oauthAccounts[provider]!.models.map(model => model.id) : [];
  // A stopped, configured guest cannot supply a live account/model catalogue.
  // Its native locked selection may reconnect unchanged; activation still proves
  // the original enrolled guest, account and model behind the setup bridge.
  const savedSelection = state?.vm.selectionLocked === true &&
    state.draft?.primaryProvider === draft.primaryProvider && state.draft?.model === draft.model &&
    state.draft?.providers.join('\0') === draft.providers.join('\0');
  const windowsBrowserAccountReady=savedSelection||state?.platform.os!=='windows'||draft.primaryProvider==='codex'||draft.providers.includes('codex');
  const draftComplete = windowsBrowserAccountReady && draft.providers.length > 0 && draft.model !== null &&
    draft.primaryProvider !== null && draft.providers.includes(draft.primaryProvider) &&
    (savedSelection || (usingPool ? pool?.models.some(model => model === draft.model) === true : modelsFor(draft.primaryProvider).some(model => model === draft.model)));
  const accountAvailable = (provider: CustomerLocalProvider) => !providerUnsupported(provider) && state?.detectedAccounts.some(account => account.provider === provider && account.status === 'available') === true;
  const accountPriority = (provider: CustomerLocalProvider) => accountAvailable(provider) ? 0 :
    provider === 'codex' ? state?.detectedAccounts.some(account => account.provider === provider && account.status === 'unavailable') ? 1 : 2 :
      oauthAccounts[provider]?.accountId ? 1 : 2;
  const orderedProviders = [...providers].sort((a, b) => Number(a.id === 'antigravity') - Number(b.id === 'antigravity') || accountPriority(a.id) - accountPriority(b.id));
  const selectedOAuth = draft.primaryProvider ? oauthAccounts[draft.primaryProvider] : undefined;
  const selectedAvailable = draft.primaryProvider !== null && accountAvailable(draft.primaryProvider);
  const modelName = (id: string) => selectedOAuth?.models.find(model => model.id === id)?.name ?? id;
  const guestProviderPreserved = (provider: CustomerLocalProvider) => {
    const copy = state?.vm.providerAccountCopies?.[provider] ?? (provider === 'codex' ? state?.vm.codexAccountCopy : undefined);
    return copy === 'copying' || copy === 'ready';
  };
  function connectOAuth(provider: CustomerOAuthProvider, mode: 'connect' | 'refresh') {
    if (!bridge?.oauthProvider || guestProviderPreserved(provider) || (mode === 'connect' && providerDeviceOnly(provider))) return;
    const label = oauthLabels[provider];
    void run(mode === 'connect' ? `Connecting ${label}…` : `Checking ${label}…`, async () => {
      setOAuthAccounts(current => ({ ...current, [provider]: undefined }));
      let view:Awaited<ReturnType<NonNullable<typeof bridge.oauthProvider>>>;
      if(provider==='grok'&&mode==='connect')setGrokConnecting(true);
      try{view=await bridge.oauthProvider!({ provider, mode });}finally{setGrokConnecting(false);setGrokCode('');}
      if (live.current) {
        setOAuthAccounts(current => ({ ...current, [provider]: view }));
        if (view.status === 'connected' && view.models.length)
          setDraft(current => ({ ...current, providers: [...new Set([...current.providers, provider])],
            primaryProvider: mode === 'connect' ? provider : current.primaryProvider,
            model: current.primaryProvider === provider && view.models.some(model => model.id === current.model) ? current.model :
              mode === 'connect' || current.primaryProvider === provider ? selectedAccountModel(view) : current.model }));
      }
    });
  }

  const guestCodexPreserved = guestProviderPreserved('codex');
  function connectSelectedProvider(provider: CustomerLocalProvider) {
    if (!aiChoicesEditable || accountAvailable(provider) || providerUnsupported(provider) || providerDeviceOnly(provider)) return;
    if (provider !== 'codex') { connectOAuth(provider, 'connect'); return; }
    if (guestCodexPreserved || !bridge?.connectProvider) return;
    void run('Signing in with ChatGPT…', async () => {
      await bridge.connectProvider!({ provider: 'codex', source: 'new-login' });
      const refreshed = await readState();
      const account = refreshed.modelAccounts?.find(value => value.provider === 'codex');
      if (live.current) setDraft(current => ({ ...withoutPool(current), providers: [...new Set([...current.providers, 'codex' as const])], primaryProvider: 'codex', model: selectedAccountModel(account) }));
    });
  }
  function selectProvider(provider: CustomerLocalProvider) {
    const connected = accountAvailable(provider);
    if (providerDeviceOnly(provider) && !connected) return;
    setDraft(current => ({ ...withoutPool(current), primaryProvider: provider,
      providers: connected ? [...new Set([...current.providers.filter(accountAvailable), provider])] : current.providers.filter(accountAvailable),
      model: current.primaryProvider === provider ? current.model : defaultModelFor(provider) }));
  }
  const models = modelsFor(draft.primaryProvider);
  const requiresConfigurationSave = state?.requiresConfigurationSave === true;
  const reconnecting = !embedded && !accountsOnly && state?.vm.setupComplete === true;
  const currentStep = state?.vm.state === 'enrolled' ? requiresConfigurationSave ? 1 : state.vm.configuration || state.draft ? 3 : 1 : 0;
  const lastAvailableStep = embedded ? Math.max(2, currentStep) : state?.vm.state === 'enrolled'
    ? state.draft || state.vm.configuration ? 3 : 2 : currentStep;
  const step = selectedStep !== null && selectedStep <= lastAvailableStep
    ? selectedStep : currentStep;
  useEffect(() => {
    if (embedded || accountsOnly || initializing || !bridge || busy || error ||
        state?.vm.runtime?.state !== 'ready' || automaticOpen.current) return;
    automaticOpen.current = true;
    void run('Opening your mini computer…', () => bridge.openDevices());
  }, [embedded, accountsOnly, initializing, bridge, busy, error, state?.vm.runtime?.state]);
  useEffect(() => {
    if (embedded || initializing || !bridge || step !== 3 || busy || error ||
        !draftComplete || requiresConfigurationSave || automaticActivation.current ||
        actionBusy.current || actionCancelled.current || (state?.platform.os==='windows'
          ? Boolean(state&&canOpenCustomerHostProduct(state))
          : state?.vm.runtime?.state==='ready'||state?.vm.runtime?.state==='starting'||state?.vm.runtime?.state==='recovering'||
            state?.vm.configuration?.state==='bootstrapping'||state?.vm.manuallyStopped===true||
            state?.vm.configuration?.state==='error'||state?.vm.runtime?.state==='error')) return;
    automaticActivation.current = true;
    void run(reconnecting ? 'Connecting to your mini computer…' : 'Preparing your mini computer…', () => bridge.activateVm());
  }, [embedded, initializing, bridge, step, busy, error, draftComplete, requiresConfigurationSave, state, reconnecting]);
  const steps = ['Set up your mini computer', 'Name your AI', 'Choose an AI provider', 'Getting your mini computer ready'];
  const descriptions = ["Set up a private mini computer for your agent's browser, files, and apps.", 'Choose how your agent appears in Aglit.', 'Connect the account your agent will use.', 'Your mini computer will appear here when the connection is ready.'];
  const nativeSetupFailed=state?.vm.configuration?.state==='error'||state?.vm.runtime?.state==='error';
  const centeredProgress=!embedded&&!nativeSetupFailed&&(progressing||step===3&&!error)&&(step===0||step===3);
  const nativePhase=state?.vm.phase;
  const readablePhase=nativePhase==='windows-installation-stopped'?(pending?'Preparing Windows…':'Windows setup is paused.'):nativePhase==='installing-windows'?'Installing Windows…':state?.platform.os==='windows'?customerWindowsSetupPhaseLabel(nativePhase,state.vm.downloadedBytes):nativePhase;
  const progressLabel=!state?'Opening Aglit…':reconnecting?(stopping?'Stopping your mini computer…':'Reconnecting…'):stopping?'Stopping setup…':readablePhase||pending||'Preparing your mini computer…';

  // Active setup owns this view. Legacy recovery instructions remain available
  // only when work settles, including an idle login requirement or actual error.
  const loadingOnly = !embedded && !error && state?.vm.configuration?.state !== 'error' &&
    state?.vm.runtime?.state !== 'error' && (busy || state?.vm.state === 'creating' && !state.vm.creationRetryAvailable || factoryPending ||
    state?.vm.configuration?.state === 'installed' && draftComplete && !requiresConfigurationSave);
  const backNavigation = !accountsOnly && !reconnecting && step > 0 && <button type="button" aria-label="Back" title="Back"
    className="absolute left-5 top-5 flex h-10 w-10 items-center justify-center rounded-full text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 focus-visible:ring-offset-2 disabled:opacity-40"
    disabled={busy} onClick={() => setSelectedStep(step - 1)}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-5 w-5" aria-hidden="true"><path d="M19 12H5m7 7-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" /></svg>
  </button>;
  if (!embedded && !accountsOnly && state?.vm.manuallyStopped === true) return <main className="flex min-h-screen items-center justify-center bg-white px-6 py-16 text-neutral-950">
    <div className="w-full max-w-sm space-y-6 text-center">
      <CustomerSetupStateHeader active={busy} title={<>{draft.employeeName || customerDefaultEmployeeName} is stopped</>}
        description={<>{pending && <p role="status" className="text-sm text-neutral-500">{pending}</p>}{error ? <SetupFailureAlert failure={error} /> : <p>Your mini computer and saved settings are preserved.</p>}</>} />
      <div className="flex justify-center gap-3">
        <button type="button" className={primaryButton} disabled={busy || initializing || !bridge}
          onClick={() => void run('Starting your mini computer…', () => bridge!.activateVm())}>Start</button>

      </div>
    </div>
  </main>;
  // Low capacity alone does not mean storage blocked this existing computer.
  const activeFailure = error ?? customerSetupFailureDetails(new Error(state?.vm.runtime?.error || state?.vm.lastSetupFailure?.error || ''));
  const hostStorageLow = activeFailure.code === 'SETUP_STORAGE_REQUIRED' && typeof state?.hostFreeGB === 'number' && state.hostFreeGB < HOST_FREE_GB_NEEDED;
  const hostStorageNotice = hostStorageLow && <p role="alert" className="text-sm leading-6 text-red-700">
    Your {state?.platform.os === 'windows' ? 'PC' : 'Mac'} has only {state?.hostFreeGB} GB of free storage. Free up space so at least {HOST_FREE_GB_NEEDED} GB is available, then try again.</p>;
  // A guest setup that keeps retrying in the background shows its latest cause.
  const retryFailure = state?.vm.lastSetupFailure ? customerSetupFailureDetails(new Error(state.vm.lastSetupFailure.error)) : null;
  const finishingFailed = Boolean(error || state?.vm.configuration?.state === 'error' || state?.vm.runtime?.state === 'error');
  if (!embedded && (step === 3 || reconnecting) && !busy && finishingFailed) return <main className="relative flex min-h-screen items-center justify-center bg-white px-6 py-16 text-neutral-950">
    <div className="w-full max-w-sm space-y-6 text-center">
      {backNavigation}
      <CustomerSetupStateHeader title={reconnecting ? 'Connection paused' : 'Setup paused'} titleClassName="text-[28px] font-semibold tracking-[-0.035em]" className="space-y-6 text-center"
        description={<><SetupFailureAlert failure={activeFailure} className="text-sm leading-6 text-neutral-600" />{hostStorageNotice}<p className="mt-6 text-sm leading-6 text-neutral-500">Your mini computer and saved settings are preserved.</p></>} />
      {(!draftComplete || requiresConfigurationSave) && !reconnecting
        ? <button className={primaryButton} onClick={() => setSelectedStep(2)}>Review AI account</button>
        : <button className={primaryButton} disabled={!bridge}
            onClick={() => bridge && void run(reconnecting ? 'Connecting to your mini computer…' : 'Preparing your mini computer…', () => bridge.activateVm())}>Try again</button>}
      {draftComplete && !requiresConfigurationSave && !reconnecting && (error ?? customerSetupFailureDetails(new Error(state?.vm.runtime?.error ?? ''))).code === 'SETUP_GUEST_MODEL_UNRESPONSIVE' &&
        <button className={`${button} ml-3`} onClick={() => setSelectedStep(2)}>Review AI account</button>}
      {!accountsOnly && state?.vm.state === 'enrolled' && <details className="space-y-3 text-left">
        <summary className="cursor-pointer text-sm text-neutral-600">Mini computer settings</summary>
        <CustomerVmControls />
        {/* The Store Host renders this page only with embedded === accountsOnly, so
            CPU and memory must be reachable here, beside the VM's own controls. */}
        <CustomerVmResourceSettings />
      </details>}
    </div>
  </main>;
  if (loadingOnly || reconnecting && !finishingFailed) return <main className="relative flex min-h-screen items-center justify-center bg-white px-6 py-16 text-neutral-950">
    {backNavigation}
    <div className="w-full max-w-md space-y-6 text-center">
      <CustomerSetupStateHeader active titleClassName="text-[28px] font-semibold tracking-[-0.035em]" className="space-y-6 text-center"
        title={!state ? 'Opening Aglit…' : reconnecting ? 'Connecting to your mini computer' : step === 0 ? 'Setting up your mini computer' : 'Getting your mini computer ready'}
        description={progressLabel} descriptionRole="status" descriptionClassName="text-sm leading-6 text-neutral-500" />
      {state?.platform.os === 'windows' && (step === 0 || step === 3) && !stopping && <CustomerWindowsSetupProgress phase={nativePhase || progressLabel} activation={step === 3} />}
      {!stopping && retryFailure && <SetupFailureAlert failure={retryFailure} recovery={busy
        ? `Setup is retrying${state!.vm.lastSetupFailure!.count > 1 ? ` (${state!.vm.lastSetupFailure!.count} attempts so far)` : ''}. Fix this to let it finish.`
        : 'Fix this, then try again.'} className="text-sm leading-6 text-neutral-600" />}
      {!stopping && hostStorageNotice}
      {!stopping && !busy && bridge && (retryFailure || hostStorageLow) && state?.vm.state === 'enrolled' && <div className="flex justify-center gap-3">
        <button className={primaryButton} onClick={() => void run(reconnecting ? 'Connecting to your mini computer…' : 'Preparing your mini computer…', () => bridge.activateVm())}>Try again</button>
        {retryFailure?.code === 'SETUP_GUEST_MODEL_UNRESPONSIVE' && !reconnecting && <button className={button} onClick={() => setSelectedStep(2)}>Review AI account</button>}
      </div>}
      {state && <button className={button} disabled={!bridge || stopping}
        onClick={() => void stop()}>{stopping ? 'Stopping…' : reconnecting ? 'Stop' : 'Cancel setup'}</button>}
    </div>
  </main>;
  return (
    <main className={embedded ? `relative ${accountsOnly ? "w-full max-w-xl " : step > 0 ? "pt-16 " : ""}text-neutral-950` : "relative flex min-h-screen items-center justify-center bg-white px-6 py-16 text-neutral-950"}>
      {backNavigation}
      <style>{`
        @keyframes aglit-setup-enter { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
        @media (prefers-reduced-motion: no-preference) { .aglit-setup-step:not([hidden]) { animation: aglit-setup-enter 240ms ease-out both; } }
      `}</style>
      <div className={embedded ? "space-y-6 text-center" : `w-full ${step === 2 ? "max-w-xl" : "max-w-[420px]"} space-y-8 text-center`}>
      {!embedded && <CustomerSetupStateHeader active={initializing || centeredProgress || busy || progressing && step !== 1}
        title={centeredProgress?(step===0?'Setting up your mini computer':'Getting your mini computer ready'):steps[step]}
        titleClassName={step===0&&!centeredProgress?'text-4xl font-semibold leading-tight tracking-[-0.035em]':'text-[28px] font-semibold leading-tight tracking-[-0.035em]'}
        description={centeredProgress?progressLabel:descriptions[step]} descriptionRole={centeredProgress?'status':undefined}
        descriptionClassName="mx-auto max-w-[340px] text-[15px] leading-6 text-neutral-500" />}
      {state?.platform.os === 'windows' && centeredProgress && !stopping && <CustomerWindowsSetupProgress phase={nativePhase || progressLabel} activation={step === 3} />}
      {!embedded && error && <SetupFailureAlert failure={error} />}
      {hostStorageNotice}
      {!state && initializing && <p role="status">Getting setup ready…</p>}
      {!state && !initializing && bridge && <button className={primaryButton}
        onClick={() => setLoadAttempt(attempt => attempt + 1)}>Retry setup</button>}
      {embedded && !accountsOnly && state?.vm.state === 'enrolled' && <CustomerVmControls disabled={busy} />}
      {embedded && !accountsOnly && state?.vm.state === 'enrolled' && <CustomerVmResourceSettings />}

      <section hidden={embedded || step !== 0} className="space-y-4" aria-label="Mini computer setup">
        <h2 className={embedded ? "text-lg font-semibold" : "sr-only"}>{steps[0]}</h2>
        {state && state.platform.supported === false && <p role="alert">{state.platform.reason === 'windows-hypervisor-unavailable' ? 'Windows virtualization could not be verified. Restart Windows and try again.' : 'Mini computer setup requires an Apple silicon Mac or a supported Windows 11 computer.'}</p>}
        {state?.platform.supported && state.platform.os === 'windows' && state.platform.preparation !== 'ready' && <div className="space-y-3">
          <p>{state.platform.preparation === 'enable-virtualization' ? 'Turn on virtualization in your computer’s startup settings, then reopen Aglit.' : state.platform.preparation === 'restart-windows' ? 'Restart Windows to finish preparing your mini computer, then reopen Aglit.' : state.platform.vmEngine === 'openvmm' ? 'Open Windows settings, choose More Windows features, and turn on Windows Hypervisor Platform. Windows may ask for administrator approval and a restart.' : 'Restore the Windows features required by this existing mini computer on its original host.'}</p>
          {state.platform.preparation === 'enable-windows-feature' && <button className={button} disabled={busy} onClick={() => bridge && void run('Opening Windows settings…', () => bridge.prepareWindows())}>Open Windows settings</button>}
        </div>}
        {state?.platform.supported && state.platform.os === 'windows' && state.platform.preparation === 'ready' && state.engine !== 'ready' && <div className="space-y-3">
          <p>{state.platform.vmEngine === 'openvmm' ? 'Enable Windows Hypervisor Platform, then restart Windows if requested.' : 'Restore the Windows features required by this existing mini computer on its original host.'}</p>
          <button className={primaryButton} disabled={busy} onClick={() => bridge && void run('Opening Windows settings…', () => bridge.installVmEngine())}>Open Windows settings</button>
        </div>}
        {state?.platform.supported && state.platform.os === 'windows' && state.vm.state === 'new' && <div className="space-y-3">
          <p className="text-sm leading-6 text-[#475467]">We’ll download Windows from Microsoft and prepare your mini computer. Each one needs a valid Windows license.</p>
        </div>}
        {(state?.vm.state === 'new' || state?.vm.creationRetryAvailable || vendorSetup && state?.vm.state === 'setup') && <div className="space-y-3">
          {state?.platform.os === 'windows' && state.vm.creationRetryAvailable && <p role="alert">Setup was interrupted. Retry setup to continue with your saved mini computer.</p>}
          {!recoveringWindowsCreation && state?.resourceOffer && creationAllocation && (state.vm.state === 'new' || state.vm.creationRetryAvailable) && <ComputerSetupAdvancedSettings offer={state.resourceOffer} value={creationAllocation} disabled={busy} onChange={setCreationResources} />}
          {!resumingSavedComputer && <div className="space-y-4 rounded-2xl bg-[#f7f8fa] p-5 text-left text-sm text-[#475467]">
            <p className="font-medium text-[#182230]">Software license terms</p>
            <ul className="space-y-2.5">{terms.documents.map(document => <li key={document.id}>
              <a className="flex items-center justify-between gap-4 rounded-sm text-[#344054] underline decoration-[#d0d5dd] underline-offset-4 hover:decoration-[#344054] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4" href={document.url} target="_blank" rel="noreferrer" onClick={event => {
                if (bridge?.openSetupTerms) { event.preventDefault(); void run('Opening license terms…', () => bridge.openSetupTerms!({ term: document.id })); }
              }}><span>{document.label}</span><svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-[#667085]" fill="none"><path d="M9 3h4v4M13 3 7 9M6 3H3v10h10v-3" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" /></svg></a>
            </li>)}</ul>
            <label className="flex min-h-11 cursor-pointer items-start gap-3 border-t border-[#e4e7ec] pt-4 leading-6"><input type="checkbox" checked={termsAccepted} disabled={busy} onChange={event => setTermsAccepted(event.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-neutral-950" />
              <span>I accept these software license terms for this mini computer.</span></label>
          </div>}
          <button className={`${primaryButton} w-full`}
            disabled={!allocationValid || !(termsAccepted || resumingSavedComputer) || !bridge || busy || !state?.platform.supported || (state.platform.os === 'windows' && (state.platform.preparation !== 'ready' || state.engine !== 'ready'))}
            onClick={() => bridge && void run('Preparing your mini computer…', () => bridge.createVm(creationInput('automatic')))}>
            {state?.vm.creationRetryAvailable || vendorSetup && state?.vm.state === 'setup' ? 'Retry setup' : 'Set up mini computer'}</button>
          {state?.platform.os === 'windows' && <details className="space-y-3 pt-1 text-sm text-[#667085]">
            <summary className="cursor-pointer rounded-sm py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">Use a Windows download you already have</summary>
            <p>If Microsoft asks you to download in your browser, choose that ISO file here.</p>
            <button className={button} disabled={busy || !bridge} onClick={() => bridge && void run('Opening Microsoft’s Windows download…', () => bridge.openWindowsDownload())}>Open Microsoft download</button>{' '}
            <button className={button} disabled={!allocationValid || busy || !(termsAccepted || resumingSavedComputer) || !bridge || !state.platform.supported || state.engine !== 'ready' || state.platform.preparation !== 'ready'} onClick={() => bridge && void run('Checking your Windows download…', () => bridge.createVm(creationInput('downloaded')))}>Use downloaded Windows</button>
          </details>}
        </div>}

        {state?.platform.supported && state.platform.os === 'mac' && !vendorSetup && state.vm.state === 'new' && bridge?.chooseDownloadedFactory && <div className="space-y-2 text-sm text-neutral-600">
          <button className={button} disabled={busy} onClick={() => void run('Checking your download…', async () => {
            const result = await bridge.chooseDownloadedFactory!();
            if (live.current && result.selected) setDownloadedFactorySelected(true);
          })}>Use downloaded mini computer</button>
          {downloadedFactorySelected && <p role="status">Your download is verified. Choose Set up mini computer to continue.</p>}
        </div>}
        {state?.vm.state === 'creating' && !state.vm.creationRetryAvailable && !centeredProgress && (state.vm.phase || typeof state.vm.downloadedBytes === 'number') && <p role="status">{state.vm.phase}
          {typeof state.vm.downloadedBytes === 'number' ? `${state.vm.phase ? ' · ' : ''}${Math.max(0, Math.floor(state.vm.downloadedBytes / 1024 / 1024))} MB downloaded` : ''}</p>}
        {state?.vm.state === 'setup' && factorySetup && <div className="space-y-3">
          {state.vm.factoryCheckpoint === 'interrupted' ? <p role="alert">Setup stopped before it could finish. Your mini computer has been preserved.</p>
            : state.vm.factoryCheckpoint === 'desktop-verified' ? <p role="alert">Your mini computer is saved. Setup needs to reconnect before you can continue.</p>
            : state.vm.factoryCheckpoint === 'account-enrolled' && <p role="status">Your mini computer’s account is ready. Its first desktop sign-in still needs to finish.</p>}
          {state.vm.factoryCheckpoint === 'account-enrolled' && <button className={button} disabled={busy}
            onClick={() => bridge && void run('Opening your mini computer…', () => bridge.openVmSetup())}>Open mini computer</button>}
        </div>}
        {state?.vm.state === 'setup' && vendorSetup && !progressing && <p role="alert">{state.vm.phase || 'Setup was interrupted. Your mini computer is preserved.'}</p>}
        {state?.vm.state === 'setup' && !state.vm.creationRetryAvailable && !factorySetup && !vendorSetup && <>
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
        {state?.vm.state === 'enrolled' && <div className="flex justify-center">
          <button type="button" className={primaryButton} disabled={busy} onClick={() => setSelectedStep(1)}>Continue</button>
        </div>}
        {(factorySetup || vendorSetup) && (state?.vm.state === 'creating' || factoryPending) && <div className="flex justify-center"><button className={button}
          disabled={stopping} onClick={() => void stop()}>{stopping ? 'Stopping…' : 'Cancel setup'}</button></div>}
      </section>
      {state?.vm.state === 'enrolled' && <section hidden={step !== 3} className="space-y-4" aria-label="Finish setup">
          {embedded && progressing && <div className="space-y-3 text-center"><CustomerProgressRing /><p role="status" className="text-sm text-neutral-500">{progressLabel}</p></div>}
          {!busy && <button className={button} onClick={() => setSelectedStep(2)}>Review AI account</button>}
          {(!draftComplete || requiresConfigurationSave) && <p role="alert">Review and save your model choices in the previous step before finishing setup.</p>}
          {!busy && (error || waitingForWindowsCodex || state.vm.configuration?.state === 'error' || state.vm.runtime?.state === 'error') &&
            <button className={primaryButton} disabled={!draftComplete || requiresConfigurationSave}
              onClick={() => bridge && void run('Preparing your mini computer…', () => bridge.activateVm())}>Try again</button>}
          {(busy || state.vm.runtime?.state !== 'stopped') && <button className={button} disabled={stopping}
            onClick={() => void stop()}>{stopping ? 'Stopping…' : 'Cancel setup'}</button>}
        {state?.vm.configuration?.state === 'waiting-for-login' && <p role="status">Sign in with ChatGPT to continue setup.</p>}
        {!busy && !error && (state?.vm.configuration?.state === 'error' || state?.vm.runtime?.state === 'error') && <SetupFailureAlert failure={customerSetupFailureDetails(new Error(state.vm.runtime?.error ?? ''))}
          recovery={state.vm.runtime?.state === 'stopped' ? 'Setup couldn’t finish. Try again.' : 'Setup couldn’t finish. Stop setup, then try again.'} />}
      </section>}
      <section hidden={step !== 1} className="aglit-setup-step mx-auto max-w-sm space-y-8 text-center" aria-label="Name your AI">
        {embedded && <h2 className="text-[28px] font-semibold tracking-[-0.035em]">Name your AI</h2>}
        <fieldset disabled={!editable} className="space-y-8">
          <CustomerSetupNameInput value={draft.employeeName} onChange={employeeName => setDraft({ ...draft, employeeName })} />
          <div className="flex justify-center"><button type="button" className={primaryButton} disabled={!draft.employeeName.trim()}
            onClick={() => { setDraft(current => ({ ...current, employeeName: current.employeeName.trim() })); setSelectedStep(2); }}>Continue</button></div>
        </fieldset>
      </section>
      <section hidden={step !== 2} className="aglit-setup-step space-y-8 text-center" aria-label="AI provider">
        {embedded && <h2 className="text-[28px] font-semibold tracking-[-0.035em]">Choose an AI provider</h2>}
        {requiresConfigurationSave && <p role="status" className="text-sm text-neutral-600">Review your account and model, then choose Continue to update your saved setup.</p>}
        <fieldset disabled={!editable&&!grokConnecting} className="space-y-7">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <span id="customer-provider-label" className="sr-only">AI provider</span>
              {initializing && <span role="status" className="text-xs text-neutral-500">Checking accounts…</span>}
            </div>
            {pool && <div className="space-y-2 pb-3">
              <button type="button" aria-pressed={usingPool} disabled={!aiChoicesEditable}
                className={`w-full rounded-xl border px-4 py-3 text-left transition-colors disabled:opacity-60 ${usingPool ? 'border-neutral-950 bg-neutral-50' : 'border-neutral-200 hover:border-neutral-400'}`}
                onClick={() => setDraft(current => current.modelSource === 'account-pool'
                  ? withoutPool({ ...current, providers: current.providers.filter(accountAvailable), model: null })
                  : { ...current, providers: ['codex'], primaryProvider: 'codex', model: pool.models[0] ?? null, modelSource: 'account-pool' })}>
                <span className="block text-sm font-medium text-neutral-950">Use your team's account pool</span>
                <span className="block text-xs text-neutral-500">{pool.name} · no sign-in needed</span>
              </button>
              {usingPool && <label className="block text-left text-sm text-neutral-700">Model
                <select className="mt-1 w-full rounded-lg border border-neutral-200 bg-white p-2 text-sm" disabled={!aiChoicesEditable}
                  value={draft.model ?? ''} onChange={event => setDraft({ ...draft, model: event.target.value || null })}>
                  {pool.models.map(id => <option key={id} value={id}>{id}</option>)}
                </select></label>}
            </div>}
            {!usingPool && <CustomerProviderModelSelection providers={orderedProviders.map(provider => ({
              id: provider.id, label: provider.label,
              available: !providerUnsupported(provider.id) && (!providerDeviceOnly(provider.id) || accountAvailable(provider.id)),
              connected: accountAvailable(provider.id), accountSetupRequired: oauthAccounts[provider.id]?.issue === 'provider-setup-required',
            }))} provider={draft.primaryProvider} onProviderChange={id => selectProvider(id as CustomerLocalProvider)}
              disabled={!aiChoicesEditable} models={models.map(id => ({ id, name: modelName(id) }))} model={draft.model ?? ''}
              onModelChange={model => setDraft({ ...draft, model: model || null })}
              showModels={selectedAvailable && models.length > 0} optionalModel={!accountsOnly}>
            {state?.platform.os==='windows'&&draft.primaryProvider&&draft.primaryProvider!=='codex'&&!windowsBrowserAccountReady&&<p role="status" className="pt-3 text-center text-xs text-neutral-500">Also connect OpenAI for browser access, then select your preferred AI provider.</p>}
            {state?.platform.os==='windows'&&grokConnecting&&bridge?.completeOAuthCode&&<form className="space-y-2 pt-3" onSubmit={event=>{event.preventDefault();if(grokSubmitting||!grokCode.trim())return;setGrokSubmitting(true);void bridge.completeOAuthCode!({provider:'grok',code:grokCode.trim()}).catch(failure=>setError(customerSetupFailureDetails(failure))).finally(()=>setGrokSubmitting(false));}}>
              <label className="block text-sm" htmlFor="grok-sign-in-code">If Grok shows a completion code, paste it here.</label>
              <input id="grok-sign-in-code" disabled={grokSubmitting||stopping} className="w-full rounded-lg border p-2" type="password" autoComplete="off" value={grokCode} maxLength={8192} onChange={event=>setGrokCode(event.target.value)} />
              <button className={button} disabled={stopping||grokSubmitting||!grokCode.trim()} type="submit">Finish Grok sign-in</button>
            </form>}
            {draft.primaryProvider && !selectedAvailable && <div className="flex min-h-10 flex-col items-center justify-center gap-3 pt-3 text-xs text-neutral-500">
              {(providerUnsupported(draft.primaryProvider) || providerDeviceOnly(draft.primaryProvider) || selectedOAuth?.issue === 'provider-setup-required') && <p role="status">{providerUnsupported(draft.primaryProvider) ? 'Antigravity does not allow its account login in other AI apps.' : providerDeviceOnly(draft.primaryProvider) ? 'Browser sign-in is unavailable for this provider. Choose another provider.' : `Finish setting up your ${providerLabels[draft.primaryProvider]} account to continue.`}</p>}
              {!providerUnsupported(draft.primaryProvider) && !providerDeviceOnly(draft.primaryProvider) && (draft.primaryProvider === 'codex' ? bridge?.connectProvider ?
                <button type="button" className={`${button} shrink-0`} disabled={busy || guestCodexPreserved} onClick={() => connectSelectedProvider('codex')}>Sign in with ChatGPT</button> : <button type="button" className="shrink-0 underline underline-offset-4" disabled={busy} onClick={() => bridge && void run('Checking accounts…', () => bridge.detectAccounts())}>Check again</button> :
                <button type="button" className={`${button} shrink-0`} disabled={busy || !bridge?.oauthProvider || guestProviderPreserved(draft.primaryProvider)}
                  onClick={() => connectOAuth(draft.primaryProvider as CustomerOAuthProvider, 'connect')}>{`Sign in with ${providerLabels[draft.primaryProvider]}`}</button>)}
            </div>}
            {draft.primaryProvider === 'codex' && !selectedAvailable && !bridge?.connectProvider && <p className="text-xs text-neutral-500">Open the installed Aglit app to sign in with ChatGPT for your mini computer.</p>}
            <p className="text-sm text-neutral-500"><a className="underline underline-offset-2" href={CUSTOMER_HOST_CONSOLE_ORIGIN + '/'}>Log in to use your existing models</a></p>
            </CustomerProviderModelSelection>}
          </div>
          {!selectedAccountsAvailable && <p role="alert" className="text-sm text-neutral-600">{draft.providers.some(provider => guestProviderPreserved(provider)) ? 'Your mini computer keeps its existing account session. Retry setup to verify the original handoff; do not sign in again.' : 'A selected account is unavailable. Check its connection or sign in again to continue.'}</p>}
          <div className="flex justify-center"><button className={primaryButton} disabled={!draft.employeeName.trim() || !draftComplete || !selectedAccountsAvailable} onClick={() => bridge && void run(accountsOnly ? 'Saving AI settings…' : 'Getting your mini computer ready…', async () => {
            const value = { ...draft, employeeName: draft.employeeName.trim() };
            await bridge.saveConfiguration(value);
            if (accountsOnly) { if (live.current) setSavedAccountDraft(JSON.stringify(value)); return; }
            if (live.current) setSelectedStep(3);
            await bridge.activateVm();
          })}>{accountsOnly ? 'Save settings' : 'Continue'}</button></div>
          {accountsOnly && savedAccountDraft === JSON.stringify(draft) && <p role="status" className="text-sm text-neutral-500">AI settings saved.</p>}
        </fieldset>
        {state?.vm.selectionLocked && <p className="text-xs text-neutral-600">Your account and model are saved. Stop setup to edit the name or model.</p>}
        {state && !editable && !busy && <p className="text-xs text-neutral-600">Stop setup before changing your AI account.</p>}
      </section>
      {pending && !stopping && !centeredProgress && <p role="status">{pending}</p>}
      {pending && !stopping && state?.platform.os === 'windows' && ['new', 'creating', 'setup'].includes(state.vm.state) && <button className={button} onClick={() => void stop()}>Cancel setup</button>}

      {(pending === 'Signing in to Codex…' || pending === 'Signing in with ChatGPT…' || ['Grok', 'Claude', 'Muse'].some(label => pending === `Connecting ${label}…`)) && !stopping && <button className={button} onClick={() => void stop()}>Cancel sign-in</button>}
      {stopping && !centeredProgress && <p role="status">Stopping setup…</p>}
      {embedded && error && <SetupFailureAlert failure={error} />}
      {step === 2 && error?.code === 'SETUP_PROVIDER_REFRESH_FAILED' && !guestCodexPreserved && <div className="flex justify-center">
        <button type="button" className={button} disabled={busy} onClick={() => bridge && void run('Checking ChatGPT…', async () => {
          await bridge.detectAccounts();
          const refreshed = await readState();
          if (!refreshed.modelAccounts?.some(account => account.provider === 'codex' && account.status === 'connected'))
            throw new Error('Aglit ChatGPT login could not be refreshed');
        })}>Retry connection</button>
      </div>}
      </div>
    </main>
  );
}
