import { useAgentSettingsAction, useAgentSettingsDeviceId } from './agent-settings-action';
import { modelProxyAction as executeModelProxyAction } from '../setup/model-proxy-action';
import { customerOAuthUnsupportedProviders } from '../../../../host-setup-shared/src/contracts/customer-oauth-account';
import { CustomerProviderModelSelection } from '../../../../host-setup-shared/src/ui/CustomerProviderModelSelection';
import { isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { ProviderSetupDialog } from '../setup/ProviderSetupDialog';
import { useEffect, useState } from 'react';
import { RuntimeApiEndpoint, providerDisplayLabel, type Provider, type RuntimeApi } from '@aglit-ai/types';
import { GlassSelectMenu } from '../shared/GlassSelectMenu';
import { customerProviderLabels } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';
import { getRuntimeAPI } from '../../api/runtime-api';
import { useSettingsStore } from '../../stores/settingsStore';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { useAuth } from '../../hooks/useAuth';
import { ModelProxySettings } from '../setup/ModelProxySettings';
import { AdvancedApiKeySettings } from '../setup/AdvancedApiKeySettings';
import { ProviderIcon } from './ProviderIcon';

type Catalog = { models: { id: string; name: string; provider: string }[]; defaultModel: string | null };
type Account = RuntimeApi.ModelConnectionSnapshot['connections'][number];
interface Props {
  employeeId: string; provider: Provider | null; model: string; onChange(provider: Provider, model: string): void;
  connectionId?: string | null; onConnectionChange?(id: string | null): void;
  showAccountControls?: boolean; disabled?: boolean; appearance?: 'light' | 'dark'; onValidityChange?(valid: boolean): void;
  useModelProxy?: boolean; onModelProxyChange?(enabled: boolean): void;
}
export function ProviderModelSelector({ employeeId, provider, model, onChange, connectionId = null, onConnectionChange,
  disabled = false, appearance = 'dark', onValidityChange, useModelProxy = false, onModelProxyChange, showAccountControls = true }: Props) {
  const { user } = useAuth();
  const settingsDeviceId = useAgentSettingsDeviceId();
  const agentSettingsAction = useAgentSettingsAction();
  const modelProxyAction = (args: Parameters<typeof executeModelProxyAction>[0]) => executeModelProxyAction({...args,employee_id:args.employee_id??employeeId},settingsDeviceId);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const localDesktop = !settingsDeviceId && !getRemoteRuntime().enabled && typeof window !== 'undefined' && typeof (window as unknown as { electronAPI?: { invoke?: unknown } }).electronAPI?.invoke === 'function';
  const settingsOpen = useSettingsStore(state => state.isOpen);
  const routeDeviceId = useRemoteScopeStore(state => state.deviceId), epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const deviceId = settingsDeviceId ?? routeDeviceId;
  const [attempt, setAttempt] = useState(0), [failure, setFailure] = useState<string | null>(null);
  const scope = JSON.stringify([employeeId, deviceId, epoch, attempt, useModelProxy, connectionId, settingsOpen, user?.id ?? user?.email ?? null]);
  const [result, setResult] = useState<{ scope: string; catalog: Catalog | null; accounts?: Account[]; proxyingEnabled: boolean; supportsProxySelection: boolean; localProxyId?: string; proxyName: string } | null>(null);
  const loaded = result?.scope === scope, catalog = loaded ? result.catalog : null;
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => { setFailure(scope); controller.abort(); }, 15000);
    setFailure(null);
    void Promise.all([
      modelProxyAction({model_action:'catalog',employee_id:employeeId,...(result?.supportsProxySelection?{use_model_proxy:useModelProxy,connection_id:connectionId}:{})}).then(value=>value.catalog_result),
      isMobileNativeRuntimeView() ? Promise.resolve(null) : modelProxyAction({model_action:'list'}).then(value=>value.snapshot).catch(()=>null),
          agentSettingsAction('overview',employeeId).catch(() => null),
    ]).then(([value, proxy, agent]) => {
      if (!value?.success || value.catalog && (!Array.isArray(value.catalog.models))) throw Error('Invalid catalog');
      if (!controller.signal.aborted) setResult({ scope, catalog: value.catalog,
        accounts: value.accounts,
        localProxyId: proxy?.proxying_enabled && proxy.connections.some(connection => connection.id === proxy.preferred_connection_id && connection.kind === 'local') ? proxy.preferred_connection_id ?? undefined : undefined,
        proxyName: agent?.agent?.name || 'this computer',
        proxyingEnabled: value.proxyingEnabled === true && (proxy?.proxying_enabled ?? true),
        supportsProxySelection: typeof value.proxyingEnabled === 'boolean' });
    }).catch(() => { if (!controller.signal.aborted) setFailure(scope); }).finally(() => clearTimeout(timeout));
    return () => { controller.abort(); clearTimeout(timeout); };
  }, [employeeId, scope, useModelProxy]);
  const accounts = loaded ? result.accounts : undefined;
  const localProxy = accounts?.find(value => value.id === result?.localProxyId && value.available && value.models.length);
  const directModels = accounts ? accounts.filter(account => account.kind === 'local' && account.available && !account.id.startsWith('local:pool:')).flatMap(account => account.models) : catalog?.models;

  const isProxy = (value: Account) => value.kind === 'remote' || value.id.startsWith('local:pool:') ||
    useModelProxy && value.id === localProxy?.id;
  const accountOptions = (accounts ?? []).filter(account => account.available && account.models.length && (
    !useModelProxy && account.kind === 'local' && !account.id.startsWith('local:pool:') && (!provider || account.models.some(value => value.provider === provider)) ||
    user && result?.proxyingEnabled && onModelProxyChange && isProxy(account)));
  // Resolve the saved connection before filtering by its saved provider. A stale
  // provider must not turn an available, explicitly selected account into an empty catalog.
  const sourceAccounts = (accounts ?? []).filter(value => value.available && value.models.length &&
    (useModelProxy ? Boolean(user && result?.proxyingEnabled) && isProxy(value)
      : value.kind === 'local' && !isProxy(value) && !value.id.startsWith('local:pool:')));
  const defaultAccounts = sourceAccounts.filter(value => value.models.some(model => model.id === catalog?.defaultModel));
  const account = sourceAccounts.find(value => value.id === connectionId) ?? (!connectionId
    ? sourceAccounts.find(value => value.id === result?.localProxyId) ??
      (defaultAccounts.length === 1 ? defaultAccounts[0] : sourceAccounts.length === 1 ? sourceAccounts[0] : undefined)
    : undefined);
  const proxies = user && result?.proxyingEnabled && onModelProxyChange && onConnectionChange
    ? (accounts ?? []).filter(value => (isProxy(value) || value.id === localProxy?.id) && value.available && value.models.length) : [];
  const providerModels = [...(directModels ?? []).filter(value => !customerOAuthUnsupportedProviders.some(provider => provider === value.provider)), ...proxies.flatMap(value => value.models)];
  const providerOptions = [...new Set(providerModels.map(value => value.provider))].filter(value => !['aglit', 'mock'].includes(value)).map(id => ({
    id, label: id === 'custom' ? 'Custom' : customerProviderLabels[id as keyof typeof customerProviderLabels] ?? providerDisplayLabel(id as Provider),
    available: true, connected: true,
  }));
  const availableModels = !loaded ? [] : account ? account.models.filter(value => value.provider === provider)
    : accounts ? [] : catalog ? catalog.models.filter(value => value.provider === provider) : [];
  useEffect(() => {
    if (!loaded || disabled || failure === scope) return;
    if (account && !connectionId) onConnectionChange?.(account.id);
    const sourceModels = (account?.models ?? (!accounts ? catalog?.models : []) ?? []).filter(value =>
      useModelProxy || !customerOAuthUnsupportedProviders.some(provider => provider === value.provider));
    if (sourceModels.some(value => value.provider === provider && value.id === model)) return;
    const providerAvailable = sourceModels.some(value => value.provider === provider);
    const recommended = sourceModels.find(value => value.id === catalog?.defaultModel &&
      (!providerAvailable || value.provider === provider));
    // Only use an admitted backend default; never invent access from a static model list.
    if (recommended) onChange(recommended.provider as Provider, recommended.id);
  }, [loaded, disabled, failure, scope, account, accounts, catalog, provider, model, useModelProxy, connectionId, onConnectionChange, onChange]);
  const modelOptions = availableModels.map(value => ({ value: value.id, label: value.name ?? value.id }));
  const valid = Boolean(loaded && failure !== scope && providerOptions.some(value => value.id === provider) && (!useModelProxy || Boolean(user && result?.proxyingEnabled)) &&
    (!accounts || account) && modelOptions.some(value => value.value === model));
  useEffect(() => { onValidityChange?.(valid); }, [valid, onValidityChange]);
  const buttonClassName = `w-full text-xs ${appearance === 'light' ? '!border-neutral-200 !bg-none !bg-white !text-neutral-950' : ''}`;
  const labelClassName = `text-xs font-medium ${appearance === 'light' ? 'text-neutral-600' : 'text-slate-300'}`;
  return <div className="space-y-4">
    <CustomerProviderModelSelection providers={providerOptions} provider={provider}
      disabled={disabled || !loaded} appearance={appearance} icon={id => <ProviderIcon provider={id} />}
      models={availableModels.map(value => ({ ...value, name: value.name ?? value.id }))} model={model}
      onModelChange={id => { const selected = availableModels.find(value => value.id === id); if (selected) onChange(selected.provider as Provider, id); }}
      onProviderChange={id => {
        const local = (accounts ?? []).find(value => value.kind === 'local' && !isProxy(value) && value.available && value.models.some(model => model.provider === id));
        const proxy = proxies.find(value => value.id === connectionId && value.models.some(model => model.provider === id)) ??
          proxies.find(value => value.models.some(model => model.provider === id));
        const current = accountOptions.find(value => value.id === connectionId && value.models.some(model => model.provider === id));
        const selected = current ?? (useModelProxy ? proxy ?? local : local ?? proxy);
        if (!selected && accounts) return;
        onModelProxyChange?.(Boolean(selected && isProxy(selected)));
        onConnectionChange?.(selected?.id ?? null);
        const next = (selected?.models ?? directModels ?? []).find(value => value.provider === id);
        onChange(id as Provider, selected?.models.some(value => value.provider === id && value.id === model) ? model : next?.id ?? '');
      }}>
    {accounts && <label className="block space-y-1.5"><span className={labelClassName}>Connection</span>
      <GlassSelectMenu value={account?.id ?? null} options={[...new Map([...(account ? [account] : []), ...accountOptions].map(value => [value.id, value])).values()].map(value => ({ value: value.id, label: isProxy(value) ? `Proxy through ${value.kind === 'remote' ? value.name : result?.proxyName}` : value.name }))}
        disabled={disabled || !loaded || !onConnectionChange} ariaLabel="Provider account" placeholder="Select an account" buttonClassName={buttonClassName}
        onChange={id => {
          const selected = accountOptions.find(value => value.id === id); if (!selected) return;
          const proxy = isProxy(selected);
          onModelProxyChange?.(proxy);
          onConnectionChange?.(id);
          const next = selected.models.find(value => value.provider === provider && value.id === model) ??
            selected.models.find(value => value.provider === provider) ?? selected.models[0];
          onChange((next?.provider ?? provider ?? 'codex') as Provider, next?.id ?? '');
        }} />
    </label>}
    <p role="status" className="text-xs text-neutral-500">{!loaded ? 'Checking voice eligibility…'
      : !account ? 'Choose an account to check voice eligibility.'
      : account.native_voice === true && account.available ? 'Voice available with this account.'
      : 'Voice unavailable with this account.'}</p>
    </CustomerProviderModelSelection>
    {showAccountControls && user && result?.supportsProxySelection && !isMobileNativeRuntimeView() && <div className="space-y-3">
      <button type="button" aria-expanded={proxyOpen} disabled={disabled} className="text-sm underline underline-offset-2"
        onClick={() => { setProxyOpen(value => !value); setAttempt(value => value + 1); }}>Manage model sharing</button>
      {proxyOpen && <ModelProxySettings standalone={appearance === 'light'} dialogZIndex={100016}
        onSettingsChange={() => setAttempt(value => value + 1)} />}
    </div>}
    {showAccountControls && !isMobileNativeRuntimeView() && <AdvancedApiKeySettings key={provider} disabled={disabled} appearance={appearance} provider={provider} model={model}
      onSaved={() => setAttempt(value => value + 1)} />}
    {showAccountControls && (localDesktop ? <div className="space-y-1.5">
      <button type="button" className="text-sm underline underline-offset-2" onClick={() => setAccountsOpen(true)}>Log in or switch provider account</button>
      <ProviderSetupDialog accountSetupOnly initialProvider={provider === 'custom' ? undefined : provider ?? undefined} initialMode={provider === 'custom' ? 'custom' : 'builtin'} zIndex={100016} isOpen={accountsOpen} onClose={() => { setAccountsOpen(false); setAttempt(value => value + 1); }} />
    </div> : <p className="text-xs text-neutral-500">Add provider accounts in the desktop or mobile app on this mini computer.</p>)}
    {!loaded && failure !== scope && <p role="status" className="text-xs text-neutral-500">Checking available models…</p>}
    {failure === scope && <p role="alert" className="text-xs text-red-700">Couldn’t load models. <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Try again</button></p>}
    {loaded && !modelOptions.length && <p role="status" className="text-xs text-neutral-500">Choose a connected provider account to see its models.</p>}
  </div>;
}
