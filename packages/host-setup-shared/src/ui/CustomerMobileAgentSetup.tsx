import type { ReactNode } from 'react';
import { selectedAccountModel } from '../contracts/provider-selection';
import { CustomerProviderModelSelection } from './CustomerProviderModelSelection';
import { useEffect, useRef, useState } from 'react';
import { customerDefaultEmployeeName, customerMacLocalProviders } from '../contracts/customer-local-setup-contract';
import {
  parseMobileAgentSetupConfiguration, parseMobileAgentSetupState, mobileOAuthProviders,
  type MobileAgentSetupAdapter, type MobileAgentSetupState, type MobileOAuthProvider,
} from '../contracts/mobile-agent-setup';
import { CustomerProgressRing } from './CustomerProgressRing';
// The phone follows the system light/dark setting, so this surface uses appearance tokens only.
import { CustomerSetupNameInput, customerSetupSystemButton as customerSetupButton, customerSetupSystemPrimaryButton as customerSetupPrimaryButton, customerProviderLabels } from './CustomerSetupFields';
import { customerSetupFailureDetails, type CustomerSetupFailureDetails } from './customerSetupFailureMessage';

// Native account IDs cannot contain a dollar sign.
const newLoginOption = '$new-login';

/** The Host account/name presentation, backed by an actual private phone computer. */
export function CustomerMobileAgentSetup({ adapter, onComplete, onCancel, existingModelsLogin }: {
  adapter: MobileAgentSetupAdapter; onComplete?(): void; onCancel?(): void; existingModelsLogin?: ReactNode;
}) {
  const [state, setState] = useState<MobileAgentSetupState | null>(null);
  const [step, setStep] = useState<'provider' | 'name'>('provider');
  const [name, setName] = useState(customerDefaultEmployeeName);
  const [model, setModel] = useState<string | null>(null);
  const providerModels = useRef<Partial<Record<MobileOAuthProvider, string | null>>>({});
  const [systemPrompt, setSystemPrompt] = useState('');
  const [pending, setPending] = useState<string | null>('Checking your AI account…');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<CustomerSetupFailureDetails | null>(null);
  const [reload, setReload] = useState(0);
  const generation = useRef(0), busy = useRef(false), completed = useRef(false);
  const callbacks = useRef({ onComplete, onCancel }); callbacks.current = { onComplete, onCancel };
  const selectedProvider = state?.account.provider ?? 'codex';
  const connected = state?.account.status === 'connected';
  const accounts = state?.accounts ?? [];
  const selectedAccountId = accounts.find(account => account.selected)?.id ?? '';
  const availableModels = connected ? state.account.models : [];
  const modelAvailable = availableModels.some(item => item.id === model);
  const apply = (value: unknown, initialize = false) => {
    const next = parseMobileAgentSetupState(value);
    setState(next);
    if (initialize) { setName(next.draft.employeeName || customerDefaultEmployeeName); setSystemPrompt(next.draft.systemPrompt); }
    const preferredModel = initialize && (next.draft.provider ?? 'codex') === next.account.provider ? next.draft.model : providerModels.current[next.account.provider] ?? null;
    const selectedModel = availableModel(next, preferredModel);
    providerModels.current[next.account.provider] = selectedModel; setModel(selectedModel);
    if (next.phase === 'ready') {
      if (!completed.current) { completed.current = true; callbacks.current.onComplete?.(); }
    } else if (initialize) setStep('provider');
  };
  useEffect(() => {
    const current = ++generation.current; busy.current = true; completed.current = false;
    setPending('Checking your AI account…'); setError(null); setSaved(false);
    void (async () => {
      if (adapter.version !== 1 || adapter.kind !== 'mobile') throw new Error('Private mobile setup is unavailable');
      const value = await adapter.getState();
      if (generation.current === current) apply(value, true);
    })().catch(failure => { if (generation.current === current) setError(customerSetupFailureDetails(failure)); })
      .finally(() => { if (generation.current === current) { busy.current = false; setPending(null); } });
    return () => { generation.current++; };
  }, [adapter, reload]);
  async function run(label: string, action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true; const current = generation.current; setPending(label); setError(null);
    try { await action(); }
    catch (failure) { if (generation.current === current) setError(customerSetupFailureDetails(failure)); }
    finally { if (generation.current === current) { busy.current = false; setPending(null); } }
  }
  const currentGeneration = generation.current;
  const busyNow = Boolean(pending) || saved;
  const canLogIn = Boolean(state && state.account.status !== 'unavailable');
  function logIn() {
    if (!canLogIn) return;
    void run(`Connecting ${customerProviderLabels[selectedProvider]}…`, async () => {
      await adapter.connectProvider({ provider: selectedProvider, source: 'new-login' });
      const value = await adapter.getState({ provider: selectedProvider });
      if (generation.current === currentGeneration) apply(value);
    });
  }
  function back() {
    if (step === 'name' && !busyNow) { setStep('provider'); return; }
    cancel();
  }
  function cancel() {
    const current = ++generation.current; busy.current = true; setPending('Going back…'); setError(null);
    void adapter.cancel().then(() => { if (generation.current === current) callbacks.current.onCancel?.(); })
      .catch(failure => { if (generation.current === current) setError(customerSetupFailureDetails(failure)); })
      .finally(() => { if (generation.current === current) { busy.current = false; setPending(null); } });
  }
  return <main className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--aglit-color-canvas)] px-6 text-[var(--aglit-color-text)]" style={{ height: 'var(--aglit-native-webview-height, 100dvh)', paddingTop: 'max(0.5rem, var(--aglit-native-safe-area-top, 0px))', paddingBottom: 'max(1rem, var(--aglit-native-safe-area-bottom, 0px))' }}>
    <nav className="mx-auto flex w-full max-w-xl shrink-0 items-center justify-between">
      {step === 'name' ? <button type="button" className="inline-flex min-h-11 items-center gap-2 text-sm text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-text)]" disabled={busyNow} onClick={back}><span aria-hidden="true" className="text-2xl">‹</span> Back</button> : <span />}
      <button type="button" className="min-h-11 px-2 text-sm text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-text)]" disabled={saved || pending === 'Going back…' || pending === 'Saving your mini computer…'} onClick={cancel}>Cancel</button>
    </nav>
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain" style={{ WebkitOverflowScrolling: 'touch' }}>
    <div className={`mx-auto w-full shrink-0 text-center ${step === 'provider' ? 'max-w-xl space-y-4 py-2' : 'my-auto max-w-[420px] space-y-8 py-6'}`}>
      <header className={step === 'provider' ? 'space-y-2' : 'space-y-4'}>
        {busyNow && <CustomerProgressRing appearance="system" />}
        <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.035em]">{step === 'provider' ? 'Choose an AI provider' : 'Name your AI'}</h1>
        <p className="mx-auto max-w-[340px] text-[15px] leading-6 text-[var(--aglit-color-secondary)]">{step === 'provider' ? 'Connect an AI account to run your AI on this phone.' : 'Choose a name for your AI.'}</p>
      </header>
      {step === 'provider' ? <section className="aglit-setup-step space-y-3 text-center" aria-label="AI provider">
        <fieldset disabled={busyNow} className="min-w-0 space-y-3">
          {/* Registration choices are independent of connected accounts and inference readiness.
              The mobile onboarding allowlist excludes device-blocked integrations. */}
          <CustomerProviderModelSelection layout="grid" appearance="system" compact providers={customerMacLocalProviders.filter(id => mobileOAuthProviders.some(provider => provider === id)).map(id => ({
            id, label: customerProviderLabels[id], available: true,
            connected: id === selectedProvider && connected,
            accountSetupRequired: id === selectedProvider && state?.account.issue === 'provider-setup-required',
          }))} provider={selectedProvider} disabled={busyNow} models={availableModels} model={model ?? ''}
            showModels={connected} onModelChange={value => { providerModels.current[selectedProvider] = value || null; setModel(value || null); }}
            onProviderChange={provider => void run('Checking account...', async () => {
              const value = await adapter.getState({ provider: provider as MobileOAuthProvider });
              if (generation.current === currentGeneration) apply(value);
            })}>
          {connected || accounts.length > 0 ? <label className="mx-auto block max-w-sm text-left text-sm text-[var(--aglit-color-secondary)]">
            AI account
            <select className="mt-2 block min-h-11 w-full rounded-xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-4 py-2 text-base text-[var(--aglit-color-text)]" value={selectedAccountId} disabled={busyNow} onChange={event => {
              const accountId = event.target.value;
              if (accountId === newLoginOption) { logIn(); return; }
              const selectAccount = adapter.selectAccount;
              if (!accountId || !selectAccount) return;
              void run('Switching account…', async () => {
                await selectAccount.call(adapter, { provider: selectedProvider, accountId });
                const value = await adapter.getState({ provider: selectedProvider });
                if (generation.current === currentGeneration) apply(value);
              });
            }}>
              <option value="" disabled>{connected && !accounts.length ? 'Current account' : 'Choose an account'}</option>
              {accounts.map(account => <option key={account.id} value={account.id} disabled={!adapter.selectAccount && !account.selected}>{account.label}</option>)}
              <option value={newLoginOption} disabled={!canLogIn}>Log in to a different account</option>
            </select>
          </label> : <button type="button" className={customerSetupButton} disabled={busyNow || !canLogIn} onClick={logIn}>
            Connect {selectedProvider === 'codex' ? 'OpenAI' : customerProviderLabels[selectedProvider]}
          </button>}
          {!connected && existingModelsLogin && <p className="text-sm text-[var(--aglit-color-secondary)]">{existingModelsLogin}</p>}
          </CustomerProviderModelSelection>
          {connected && !availableModels.length && <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">No models are available for this account. Check its connection and try again.</p>}
        </fieldset>
        {connected && existingModelsLogin && <p className="text-sm text-[var(--aglit-color-secondary)]">{existingModelsLogin}</p>}
      </section> : <section className="aglit-setup-step mx-auto max-w-sm space-y-8 text-center" aria-label="Name your AI">
        <fieldset disabled={busyNow} className="space-y-8">
          <CustomerSetupNameInput appearance="system" value={name} onChange={setName} />
          <details className="text-left"><summary className="cursor-pointer text-xs text-[var(--aglit-color-secondary)]">More options</summary><label className="mt-3 block text-sm">Instructions<textarea className="mt-2 block w-full rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-3 py-2 text-base text-[var(--aglit-color-text)]" rows={4} maxLength={16000} value={systemPrompt} onChange={event => setSystemPrompt(event.target.value)} /></label></details>
          <button type="button" className={customerSetupPrimaryButton} disabled={busyNow || !name.trim() || !connected || !modelAvailable} onClick={() => void run('Saving your mini computer…', async () => {
            const input = parseMobileAgentSetupConfiguration({ employeeName: name.trim(), provider: selectedProvider, model, systemPrompt });
            await adapter.saveConfiguration(input);
            if (generation.current !== currentGeneration) return;
            setSaved(true);
            if (!completed.current) { completed.current = true; callbacks.current.onComplete?.(); }
          })}>Continue</button>
        </fieldset>
      </section>}
      {error && <div role="alert" className="text-sm text-[var(--aglit-color-danger)]"><p>{error.message}</p></div>}
      {!state && !busyNow && <button type="button" className={customerSetupPrimaryButton} onClick={() => setReload(value => value + 1)}>Try again</button>}
      {(pending || saved) && <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">{saved ? 'Opening your mini computer…' : pending}</p>}
    </div>
    </div>
    {step === 'provider' && connected && <footer className="mx-auto w-full max-w-sm shrink-0 pt-2 text-center">
      <button type="button" className={customerSetupPrimaryButton} disabled={busyNow || !modelAvailable} onClick={() => setStep('name')}>Continue</button>
    </footer>}
  </main>;
  function availableModel(value: MobileAgentSetupState, selected: string | null) {
    return selectedAccountModel(value.account, selected);
  }
}
