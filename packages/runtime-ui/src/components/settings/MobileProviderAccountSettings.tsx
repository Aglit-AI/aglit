import { ExistingModelsLoginLink } from './ExistingModelsLoginLink';
import { useEffect, useRef, useState } from 'react';
import { GlassSelectMenu } from '../shared/GlassSelectMenu';
import { ProviderIcon } from './ProviderIcon';
import { mobileNativeRuntimeAgentId, mobileNativeRuntimeBridge, isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { mobileOAuthProviders, parseMobileAgentSetupState, type MobileAgentSetupState, type MobileOAuthProvider } from '../../../../host-setup-shared/src/contracts/mobile-agent-setup';
import { customerProviderLabels, customerSetupButton, customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

/** The native adapter owns account custody; credentials never enter this form. */
export function MobileProviderAccountSettings({ agentId }: { agentId: string }) {
  const adapter = isMobileNativeRuntimeView() && mobileNativeRuntimeAgentId() === agentId ? mobileNativeRuntimeBridge()?.setup : undefined;
  const [state, setState] = useState<MobileAgentSetupState>();
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const alive = useRef(false), pending = useRef(false);
  const apply = (value: unknown) => {
    const next = parseMobileAgentSetupState(value);
    setState(next); setModel(next.account.defaultModel ?? '');
  };
  const run = async (action: () => Promise<void>) => {
    if (!adapter || pending.current) return;
    pending.current = true; setBusy(true); setError(''); setMessage('');
    try { await action(); }
    catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : 'Couldn’t update provider account.'); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  useEffect(() => {
    alive.current = true;
    void run(async () => { const value = await adapter!.getState(); if (alive.current) apply(value); });
    return () => { alive.current = false; void adapter?.resetProviderSelection?.().catch(() => {}); };
  }, [adapter]);
  if (!adapter) return <p role="status" className="text-sm text-neutral-500">Open this mini computer in the mobile app to manage its provider accounts.</p>;
  const connected = state?.account.status === 'connected';
  const supported = mobileOAuthProviders.filter(provider => state?.capabilities?.some(value => value.provider === provider && value.supported) ?? provider === 'codex');
  return <div className="space-y-5">
    <p className="text-sm text-neutral-500">Choose a provider and model for this phone’s mini computer. <ExistingModelsLoginLink />.</p>
    <label className="block space-y-2 text-sm font-medium">Provider
      <GlassSelectMenu ariaLabel="AI provider" value={state?.account.provider ?? null}
        options={supported.map(provider => ({ value: provider, label: customerProviderLabels[provider], icon: <ProviderIcon provider={provider} /> }))}
        disabled={busy || !state} buttonClassName="w-full !border-neutral-200 !bg-none !bg-white !text-neutral-950"
        onChange={provider => void run(async () => {
          const value = await adapter.getState({ provider }); if (alive.current) apply(value);
        })} />
    </label>
    {state && state.accounts && state.accounts.length > 0 && <label className="block space-y-2 text-sm font-medium">Account
      <GlassSelectMenu ariaLabel="Provider account" value={state.accounts.find(account => account.selected)?.id ?? null}
        options={state.accounts.map(account => ({ value: account.id, label: account.label }))}
        disabled={busy || !adapter.selectAccount} buttonClassName="w-full !border-neutral-200 !bg-none !bg-white !text-neutral-950"
        placeholder="Choose an account" onChange={accountId => void run(async () => {
          await adapter.selectAccount!({ provider: state.account.provider, accountId });
          const value = await adapter.getState({ provider: state.account.provider }); if (alive.current) apply(value);
        })} />
    </label>}
    {connected && <label className="block space-y-2 text-sm font-medium">Model
      <select aria-label="AI model" className="block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base" value={model} disabled={busy} onChange={event => setModel(event.target.value)}>
        <option value="">Choose a model</option>{state.account.models.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}
      </select>
    </label>}
    {busy && <p role="status" className="text-sm text-neutral-500">Checking provider account…</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {message && <p role="status" className="text-sm text-neutral-600">{message}</p>}
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className={customerSetupButton} disabled={busy || !state || state.account.status === 'unavailable'} onClick={() => void run(async () => {
        if (!state) return;
        await adapter.connectProvider({ provider: state.account.provider, source: 'new-login' });
        const value = await adapter.getState({ provider: state.account.provider }); if (alive.current) apply(value);
      })}>{busy ? 'Opening sign-in…' : connected ? 'Switch account' : 'Log in'}</button>
    {connected && <button type="button" className={customerSetupPrimaryButton} disabled={busy || !state.account.models.some(value => value.id === model)} onClick={() => void run(async () => {
      const current = parseMobileAgentSetupState(await adapter.getState({ provider: state.account.provider }));
      await adapter.saveConfiguration({ employeeName: current.draft.employeeName, systemPrompt: current.draft.systemPrompt, provider: current.account.provider, model });
      if (alive.current) { setMessage('Model saved for new chats.'); }
    })}>Save model</button>}
    </div>

  </div>;
}
