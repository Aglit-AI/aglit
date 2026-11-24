import { useAgentSettingsDeviceId } from './agent-settings-action';
import { modelProxyAction as executeModelProxyAction } from '../setup/model-proxy-action';
import { CustomerProviderModelSelection } from '../../../../host-setup-shared/src/ui/CustomerProviderModelSelection';
import { ExistingModelsLoginLink } from './ExistingModelsLoginLink';
import { useEffect, useRef, useState } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { ProviderIcon } from './ProviderIcon';
import { getRuntimeAPI } from '../../api/runtime-api';
import { mobileNativeRuntimeEmployeeId, mobileNativeRuntimeBridge, isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { mobileOAuthProviders, parseMobileAgentSetupState, type MobileAgentSetupAdapter, type MobileAgentSetupState, type MobileOAuthProvider } from '../../../../host-setup-shared/src/contracts/mobile-agent-setup';
import { customerProviderLabels, customerSetupButton, customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

type ModelCatalog = RuntimeApi.GetAgentModelCatalogOutput;

/** The native or device adapter owns account custody; credentials never enter this form.
 * A device adapter opens provider sign-in on that computer (local or remote) and the
 * person finishes it there. */
export function MobileProviderAccountSettings({ employeeId, startWithLocalAccounts = false, deviceAdapter }: {
  employeeId: string; startWithLocalAccounts?: boolean; deviceAdapter?: MobileAgentSetupAdapter;
}) {
  const deviceId = useAgentSettingsDeviceId();
  const modelProxyAction = (args: Parameters<typeof executeModelProxyAction>[0]) => executeModelProxyAction(args,deviceId);
  const adapter = deviceAdapter ?? (isMobileNativeRuntimeView() && mobileNativeRuntimeEmployeeId() === employeeId ? mobileNativeRuntimeBridge()?.setup : undefined);
  const owner = deviceAdapter ? 'computer' : 'phone';
  const [signingIn, setSigningIn] = useState(false);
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
  const readCatalog = async (shared?:boolean,id?:string|null) => (await modelProxyAction({
    model_action:'catalog',employee_id:employeeId,...(shared===undefined?{}:{use_model_proxy:shared}),...(shared&&id?{connection_id:id}:{}),
  })).catalog_result;
  const loadLocal = async (provider?: MobileOAuthProvider) => {
    // Read the selected local source even when the saved source is still shared.
    // Otherwise switching to local leaves capabilities unset and shows only Codex.
    const next = parseMobileAgentSetupState(await adapter!.getState(provider ? { provider } : undefined));
    if (alive.current) {
      setState(next);
      setModel(previous => next.account.models.some(value => value.id === previous)
        ? previous : next.account.defaultModel ?? '');
    }
  };
  const loadSaved = async () => {
    // Keep source recovery available even if the saved connection is unavailable.
    // A device adapter reads the addressed computer; the route API may be another computer.
    const settings = deviceAdapter
      ? await readCatalog().then(({ settings: value }) => ({ chatProvider: value.provider ?? 'codex', chatModel: value.model, useModelProxy: value.useModelProxy }))
      : await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT, { input: { employeeId }, cache: 'no-store', signal: AbortSignal.timeout(15000) })
        .then(agent => agent.success ? agent.agent.providerSettings : undefined);
    if (!settings?.chatProvider) throw new Error('Couldn’t load model settings.');
    if (!alive.current) return;
    setSaved({ provider: settings.chatProvider, model: settings.chatModel ?? null, useModelProxy: settings.useModelProxy });
    if (startWithLocalAccounts) {
      await loadLocal(mobileOAuthProviders.find(provider => provider === settings.chatProvider));
      return;
    }
    setUseModelProxy(settings.useModelProxy === true); setModel(settings.chatModel ?? '');
    // Local sign-in and provider choices must remain usable before a catalog exists.
    if (!settings.useModelProxy) { await loadLocal(settings.chatProvider as MobileOAuthProvider); return; }
    const value = await readCatalog();
    if (!alive.current) return;
    setSaved(value.settings); setCatalog(value);
    setUseModelProxy(value.settings.useModelProxy === true);
    setConnectionId(value.settings.connectionId ?? null); setModel(value.settings.model ?? '');
    if (!value.settings.useModelProxy) await loadLocal(value.settings.provider as MobileOAuthProvider);
  };
  useEffect(() => {
    alive.current = true;
    void run(loadSaved);
    return () => { alive.current = false; void adapter?.resetProviderSelection?.().catch(() => {}); };
  }, [adapter, employeeId, startWithLocalAccounts]);
  if (!adapter) return <p role="status" className="text-sm text-neutral-500">Open this mini computer in the mobile app to manage its provider accounts.</p>;
  const accounts = catalog?.accounts ?? [];
  const connection = accounts.find(account => account.id === connectionId || account.connection_ids?.includes(connectionId ?? ''));
  const localProvider = state?.account.provider ?? saved?.provider;
  const models = useModelProxy ? connection?.models ?? [] : state?.account.models ?? [];
  const connected = !useModelProxy && state?.account.status === 'connected';
  const supported = mobileOAuthProviders.filter(provider => state?.capabilities?.some(value => value.provider === provider && value.supported) ?? provider === 'codex');
  const localAccountControls = !useModelProxy;
  const valid = Boolean(saved && (useModelProxy ? connection?.available : connected) && models.some(value => value.id === model));
  const selectSource = (shared: boolean) => void run(async () => {
    setUseModelProxy(shared); setConnectionId(null); setModel(''); setCatalog(undefined);
    if (!shared) { await loadLocal(saved?.provider as MobileOAuthProvider); return; }
    await adapter.resetProviderSelection?.();
    const value = await readCatalog(true);
    if (alive.current) setCatalog(value);
  });
  return <div className="space-y-5">
    <p className="text-sm text-neutral-500">Choose the provider and model for new chats. <ExistingModelsLoginLink /></p>
    <label className="block space-y-2 text-sm font-medium">Model source
      <select aria-label="Model source" value={useModelProxy ? 'shared' : 'local'}
        disabled={busy || !saved} className="block w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-neutral-950"
        onChange={event => selectSource(event.target.value === 'shared')}>
        <option value="local">This {owner}'s accounts</option>
        <option value="shared" disabled={saved?.provider !== 'codex'}>Shared models</option>
      </select>
    </label>
    <CustomerProviderModelSelection layout="grid" providers={(useModelProxy
      ? [...new Set((connection?.models ?? []).map(value => value.provider ?? 'codex'))] : supported).map(id => ({
        id, label: customerProviderLabels[id as MobileOAuthProvider] ?? id, available: true,
        connected: useModelProxy ? Boolean(connection?.available) : id === localProvider && connected,
      }))} provider={useModelProxy ? 'codex' : localProvider ?? null} models={models} model={model}
      disabled={busy || (useModelProxy ? !catalog : !state)} showModels={useModelProxy || connected || models.length > 0}
      icon={id => <ProviderIcon provider={id} />} onModelChange={value => { setModel(value); setMessage(''); }}
      onProviderChange={provider => { if (!useModelProxy) void run(async () => { setModel(''); setCatalog(undefined); await loadLocal(provider as MobileOAuthProvider); }); }}>
    {useModelProxy ? <label className="block space-y-2 text-sm font-medium">Account
      <select aria-label="Shared model account" value={connection?.id ?? ''}
        disabled={busy || !catalog} className="block w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-neutral-950"
        onChange={event => { const id = event.target.value; void run(async () => {
          setConnectionId(id); setModel(''); setCatalog(undefined);
          const value = await readCatalog(true, id); if (alive.current) setCatalog(value);
        }); }}>
        <option value="" disabled>Choose an account</option>
        {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
      </select>
    </label> : <>
    {localAccountControls && state && state.accounts && state.accounts.length > 0 && <label className="block space-y-2 text-sm font-medium">Account
      <select aria-label="Provider account" value={state.accounts.find(account => account.selected)?.id ?? ''}
        disabled={busy || !adapter.selectAccount || !localAccountControls} className="block w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-neutral-950"
        onChange={event => { const accountId = event.target.value; void run(async () => {
          setModel(''); setCatalog(undefined);
          await adapter.selectAccount!({ provider: state.account.provider, accountId });
          await loadLocal(state.account.provider);
        }); }}>
        <option value="" disabled>Choose an account</option>
        {state.accounts.map(account => <option key={account.id} value={account.id}>{account.label}</option>)}
      </select>
    </label>}
    {!localAccountControls && <p className="text-sm text-neutral-500">Save a local model to manage this {owner}’s provider accounts.</p>}
    </>}
    {connection?.available && connection.native_voice === true &&
      <p role="status" className="text-xs text-emerald-700">Voice supported</p>}
    </CustomerProviderModelSelection>
    {useModelProxy && catalog && !accounts.length && <p role="status" className="text-sm text-neutral-500">No shared model connections are available.</p>}
    {busy && signingIn && deviceAdapter ? <p role="status" className="text-sm text-neutral-600">
      Sign-in opened on that computer. Finish signing in in its browser — this page updates when the account is added.</p>
      : busy && <p role="status" className="text-sm text-neutral-500">Checking model settings…</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error} <button type="button" className="underline" disabled={busy} onClick={() => void run(saved ? async () => {
      if (useModelProxy) { const value = await readCatalog(true, connectionId); if (alive.current) setCatalog(value); }
      else await loadLocal(state?.account.provider);
    } : loadSaved)}>Try again</button></p>}
    {message && <p role="status" className="text-sm text-neutral-600">{message}</p>}
    <div className="flex flex-wrap items-center gap-3">
      {!useModelProxy && <button type="button" className={customerSetupButton} disabled={busy || !state || !localAccountControls || state.account.status === 'unavailable'} onClick={() => void run(async () => {
        if (!state) return;
        setSigningIn(true);
        try { await adapter.connectProvider({ provider: state.account.provider, source: 'new-login' }); }
        finally { if (alive.current) setSigningIn(false); }
        setModel(''); await loadLocal(state.account.provider);
        if (alive.current && deviceAdapter) setMessage('Account available on that computer.');
      })}>{busy && signingIn ? (deviceAdapter ? 'Waiting for sign-in…' : 'Opening sign-in…') : busy ? 'Opening sign-in…' : connected ? 'Add Account' : 'Log in'}</button>}
    <button type="button" className={customerSetupPrimaryButton} disabled={busy || !valid} onClick={() => void run(async () => {
      const provider = useModelProxy ? 'codex' : localProvider as MobileOAuthProvider;
      await modelProxyAction({model_action:'select',employee_id:employeeId,provider,model_id:model,use_model_proxy:useModelProxy,connection_id:useModelProxy?connectionId:null});
      const value = await readCatalog();
      if (value.settings.provider !== provider || value.settings.model !== model || (value.settings.useModelProxy === true) !== useModelProxy ||
          (value.settings.connectionId ?? null) !== (useModelProxy ? connectionId : null)) throw new Error('Model settings could not be confirmed. Reopen settings to check the saved selection.');
      if (alive.current) {
        setSaved(value.settings); setCatalog(value);
        if (!useModelProxy) await loadLocal(provider);
        if (alive.current) setMessage('Model saved for new chats.');
      }
    })}>Save model</button>
    </div>
  </div>;
}
