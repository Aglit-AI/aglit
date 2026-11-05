import { ExistingModelsLoginLink } from './ExistingModelsLoginLink';
import { useEffect, useRef, useState } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { GlassSelectMenu } from '../shared/GlassSelectMenu';
import { ProviderIcon } from './ProviderIcon';
import { getRuntimeAPI } from '../../api/runtime-api';
import { mobileNativeRuntimeAgentId, mobileNativeRuntimeBridge, isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { mobileOAuthProviders, parseMobileAgentSetupState, type MobileAgentSetupState, type MobileOAuthProvider } from '../../../../host-setup-shared/src/contracts/mobile-agent-setup';
import { customerProviderLabels, customerSetupButton, customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

type ModelCatalog = RuntimeApi.GetAgentModelCatalogOutput;

/** The native adapter owns account custody; credentials never enter this form. */
export function MobileProviderAccountSettings({ agentId }: { agentId: string }) {
  const adapter = isMobileNativeRuntimeView() && mobileNativeRuntimeAgentId() === agentId ? mobileNativeRuntimeBridge()?.setup : undefined;
  const [state, setState] = useState<MobileAgentSetupState>();
  const [saved, setSaved] = useState<ModelCatalog['settings']>();
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [useModelProxy, setUseModelProxy] = useState(false);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const alive = useRef(false), pending = useRef(false);
  const run = async (action: () => Promise<void>) => {
    if (!adapter || pending.current) return;
    pending.current = true; setBusy(true); setError(''); setMessage('');
    try { await action(); }
    catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : 'Couldn’t update model settings.'); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  const readCatalog = (shared?: boolean, id?: string | null) => getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_MODEL_CATALOG, {
    input: { agentId, ...(shared === undefined ? {} : { useModelProxy: shared }), ...(shared && id ? { connectionId: id } : {}) },
    cache: 'no-store', signal: AbortSignal.timeout(15000),
  });
  const loadLocal = async (provider?: MobileOAuthProvider, savedShared = saved?.useModelProxy === true) => {
    // Setup follows the saved source; do not present shared status as local OAuth.
    if (!savedShared) {
      const next = parseMobileAgentSetupState(await adapter!.getState(provider ? { provider } : undefined));
      if (alive.current) setState(next);
    }
    const value = await readCatalog(false);
    if (alive.current) setCatalog(value);
  };
  const loadSaved = async () => {
    // Keep source recovery available even if the saved connection is unavailable.
    const agent = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT, { input: { agentId }, cache: 'no-store', signal: AbortSignal.timeout(15000) });
    const settings = agent.agent.providerSettings;
    if (!agent.success || !settings?.chatProvider) throw new Error('Couldn’t load model settings.');
    if (!alive.current) return;
    setSaved({ provider: settings.chatProvider, model: settings.chatModel ?? null, useModelProxy: settings.useModelProxy });
    setUseModelProxy(settings.useModelProxy === true); setModel(settings.chatModel ?? '');
    const value = await readCatalog();
    if (!alive.current) return;
    setSaved(value.settings); setCatalog(value);
    setUseModelProxy(value.settings.useModelProxy === true);
    setConnectionId(value.settings.connectionId ?? null); setModel(value.settings.model ?? '');
    if (!value.settings.useModelProxy) await loadLocal(value.settings.provider as MobileOAuthProvider, false);
  };
  useEffect(() => {
    alive.current = true;
    void run(loadSaved);
    return () => { alive.current = false; void adapter?.resetProviderSelection?.().catch(() => {}); };
  }, [adapter, agentId]);
  if (!adapter) return <p role="status" className="text-sm text-neutral-500">Open this mini computer in the mobile app to manage its provider accounts.</p>;
  const accounts = (catalog?.accounts ?? []).filter(account => account.kind === 'remote');
  const connection = accounts.find(account => account.id === connectionId);
  const localProvider = saved?.useModelProxy ? saved.provider : state?.account.provider ?? saved?.provider;
  const models = useModelProxy ? connection?.models ?? [] : catalog?.catalog?.models.filter(value => value.provider === localProvider) ?? [];
  const connected = !useModelProxy && !saved?.useModelProxy && state?.account.status === 'connected';
  const supported = mobileOAuthProviders.filter(provider => state?.capabilities?.some(value => value.provider === provider && value.supported) ?? provider === 'codex');
  const localAccountControls = !saved?.useModelProxy;
  const valid = Boolean(saved && (useModelProxy ? connection?.available : saved.useModelProxy || connected) && models.some(value => value.id === model));
  const selectSource = (shared: boolean) => void run(async () => {
    setUseModelProxy(shared); setConnectionId(null); setModel(''); setCatalog(undefined);
    if (!shared) { await loadLocal(saved?.provider as MobileOAuthProvider); return; }
    await adapter.resetProviderSelection?.();
    const value = await readCatalog(true);
    if (alive.current) setCatalog(value);
  });
  return <div className="space-y-5">
    <p className="text-sm text-neutral-500">Choose the provider and model for new chats. <ExistingModelsLoginLink />.</p>
    <label className="block space-y-2 text-sm font-medium">Model source
      <GlassSelectMenu ariaLabel="Model source" value={useModelProxy ? 'shared' : 'local'}
        options={[{ value: 'local', label: 'This phone’s accounts' }, { value: 'shared', label: 'Shared models', disabled: saved?.provider !== 'codex',
          description: saved?.provider !== 'codex' ? 'Save ChatGPT as this phone’s provider first.' : undefined }]}
        disabled={busy || !saved} buttonClassName="w-full !border-neutral-200 !bg-none !bg-white !text-neutral-950"
        onChange={source => selectSource(source === 'shared')} />
    </label>
    {useModelProxy ? <label className="block space-y-2 text-sm font-medium">Connection
      <GlassSelectMenu ariaLabel="Shared model connection" value={connectionId}
        options={accounts.map(account => ({ value: account.id, label: account.name, description: account.available ? undefined : 'Connect to verify and load shared models.' }))}
        disabled={busy || !catalog} buttonClassName="w-full !border-neutral-200 !bg-none !bg-white !text-neutral-950"
        placeholder="Choose a connection" onChange={id => void run(async () => {
          setConnectionId(id); setModel(''); setCatalog(undefined);
          const value = await readCatalog(true, id); if (alive.current) setCatalog(value);
        })} />
    </label> : <>
    <label className="block space-y-2 text-sm font-medium">Provider
      <GlassSelectMenu ariaLabel="AI provider" value={(localProvider as MobileOAuthProvider) ?? null}
        options={supported.map(provider => ({ value: provider, label: customerProviderLabels[provider], icon: <ProviderIcon provider={provider} /> }))}
        disabled={busy || !state || !localAccountControls} buttonClassName="w-full !border-neutral-200 !bg-none !bg-white !text-neutral-950"
        onChange={provider => void run(async () => { setModel(''); setCatalog(undefined); await loadLocal(provider); })} />
    </label>
    {localAccountControls && state && state.accounts && state.accounts.length > 0 && <label className="block space-y-2 text-sm font-medium">Account
      <GlassSelectMenu ariaLabel="Provider account" value={state.accounts.find(account => account.selected)?.id ?? null}
        options={state.accounts.map(account => ({ value: account.id, label: account.label }))}
        disabled={busy || !adapter.selectAccount || !localAccountControls} buttonClassName="w-full !border-neutral-200 !bg-none !bg-white !text-neutral-950"
        placeholder="Choose an account" onChange={accountId => void run(async () => {
          setModel(''); setCatalog(undefined);
          await adapter.selectAccount!({ provider: state.account.provider, accountId });
          await loadLocal(state.account.provider);
        })} />
    </label>}
    {!localAccountControls && <p className="text-sm text-neutral-500">Save a local model to manage this phone’s provider accounts.</p>}
    </>}
    {(useModelProxy || connected || models.length > 0) && <label className="block space-y-2 text-sm font-medium">Model
      <select aria-label="AI model" className="block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base" value={model} disabled={busy || !catalog} onChange={event => { setModel(event.target.value); setMessage(''); }}>
        <option value="">Choose a model</option>{models.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}
      </select>
    </label>}
    {useModelProxy && catalog && !accounts.length && <p role="status" className="text-sm text-neutral-500">No shared model connections are available.</p>}
    {busy && <p role="status" className="text-sm text-neutral-500">Checking model settings…</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error} <button type="button" className="underline" disabled={busy} onClick={() => void run(saved ? async () => {
      if (useModelProxy) { const value = await readCatalog(true, connectionId); if (alive.current) setCatalog(value); }
      else await loadLocal(state?.account.provider);
    } : loadSaved)}>Try again</button></p>}
    {message && <p role="status" className="text-sm text-neutral-600">{message}</p>}
    <div className="flex flex-wrap items-center gap-3">
      {!useModelProxy && <button type="button" className={customerSetupButton} disabled={busy || !state || !localAccountControls || state.account.status === 'unavailable'} onClick={() => void run(async () => {
        if (!state) return;
        await adapter.connectProvider({ provider: state.account.provider, source: 'new-login' });
        setModel(''); await loadLocal(state.account.provider);
      })}>{busy ? 'Opening sign-in…' : connected ? 'Switch account' : 'Log in'}</button>}
    <button type="button" className={customerSetupPrimaryButton} disabled={busy || !valid} onClick={() => void run(async () => {
      const provider = useModelProxy ? 'codex' : localProvider as MobileOAuthProvider;
      if (!useModelProxy && provider !== saved!.provider) {
        const current = parseMobileAgentSetupState(await adapter.getState({ provider }));
        await adapter.saveConfiguration({ employeeName: current.draft.employeeName, systemPrompt: current.draft.systemPrompt, provider, model });
      } else {
        await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.UPDATE_AGENT_MODEL_SELECTION, {
          input: { agentId, provider, model, useModelProxy, connectionId: useModelProxy ? connectionId : null },
          transport: 'http', signal: AbortSignal.timeout(15000),
        });
      }
      const value = await readCatalog();
      if (value.settings.provider !== provider || value.settings.model !== model || (value.settings.useModelProxy === true) !== useModelProxy ||
          (value.settings.connectionId ?? null) !== (useModelProxy ? connectionId : null)) throw new Error('Model settings could not be confirmed. Reopen settings to check the saved selection.');
      if (alive.current) {
        setSaved(value.settings); setCatalog(value);
        if (!useModelProxy) await loadLocal(provider, false);
        if (alive.current) setMessage('Model saved for new chats.');
      }
    })}>Save model</button>
    </div>
  </div>;
}
