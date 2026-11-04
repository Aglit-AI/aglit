import { isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { ProviderSetupDialog } from '../setup/ProviderSetupDialog';
import { useEffect, useMemo, useState } from 'react';
import { RuntimeApiEndpoint, PROVIDER_MODELS, getProviderModels, providerDisplayLabel, type Provider, type RuntimeApi } from '@aglit-ai/types';
import { GlassSelectMenu } from '../shared/GlassSelectMenu';
import { CustomerSetupModelSelect } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';
import { getRuntimeAPI } from '../../api/runtime-api';
import { useSettingsStore } from '../../stores/settingsStore';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { ProviderIcon } from './ProviderIcon';

type Catalog = { models: { id: string; name: string; provider: string }[]; defaultModel: string | null };
type Account = RuntimeApi.ModelConnectionSnapshot['connections'][number];
interface Props {
  agentId: string; provider: Provider | null; model: string; onChange(provider: Provider, model: string): void;
  connectionId?: string | null; onConnectionChange?(id: string | null): void;
  showAccountControls?: boolean; disabled?: boolean; appearance?: 'light' | 'dark'; onValidityChange?(valid: boolean): void;
  useModelProxy?: boolean; onModelProxyChange?(enabled: boolean): void;
}
export function ProviderModelSelector({ agentId, provider, model, onChange, connectionId = null, onConnectionChange,
  disabled = false, appearance = 'dark', onValidityChange, useModelProxy = false, onModelProxyChange, showAccountControls = true }: Props) {
  const [accountsOpen, setAccountsOpen] = useState(false);
  const localDesktop = !getRemoteRuntime().enabled && typeof window !== 'undefined' && typeof (window as unknown as { electronAPI?: { invoke?: unknown } }).electronAPI?.invoke === 'function';
  const settingsOpen = useSettingsStore(state => state.isOpen);
  const deviceId = useRemoteScopeStore(state => state.deviceId), epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const [attempt, setAttempt] = useState(0), [failure, setFailure] = useState<string | null>(null);
  const scope = JSON.stringify([agentId, deviceId, epoch, attempt, useModelProxy, settingsOpen]);
  const [result, setResult] = useState<{ scope: string; catalog: Catalog | null; accounts?: Account[]; proxyingEnabled: boolean; supportsProxySelection: boolean } | null>(null);
  const loaded = result?.scope === scope, catalog = loaded ? result.catalog : null;
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => { setFailure(scope); controller.abort(); }, 15000);
    setFailure(null);
    void Promise.all([
      getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_MODEL_CATALOG, { input: { agentId, ...(result?.supportsProxySelection ? { useModelProxy } : {}) }, cache: 'no-store', signal: controller.signal }),
      isMobileNativeRuntimeView() ? Promise.resolve(null) : getRuntimeAPI().requestEndpoint(getRemoteRuntime().enabled ? RuntimeApiEndpoint.LIST_MODEL_CONNECTIONS : RuntimeApiEndpoint.GET_LOCAL_MODEL_HOST_SETTINGS, { input: {}, cache: 'no-store', signal: controller.signal })
        .then(value => 'snapshot' in value ? value.snapshot : value).catch(() => null),
    ]).then(([value, proxy]) => {
      if (!value?.success || value.catalog && (!Array.isArray(value.catalog.models) || value.catalog.models.length > 512)) throw Error('Invalid catalog');
      if (!controller.signal.aborted) setResult({ scope, catalog: value.catalog,
        accounts: value.accounts,
        proxyingEnabled: value.proxyingEnabled === true && (proxy?.proxying_enabled ?? true),
        supportsProxySelection: typeof value.proxyingEnabled === 'boolean' });
    }).catch(() => { if (!controller.signal.aborted) setFailure(scope); }).finally(() => clearTimeout(timeout));
    return () => { controller.abort(); clearTimeout(timeout); };
  }, [agentId, scope, useModelProxy]);
  const accounts = loaded ? result.accounts : undefined;
  const directModels = accounts ? accounts.filter(account => account.kind === 'local' && account.available && !account.id.startsWith('local:pool:')).flatMap(account => account.models) : catalog?.models;
  const providerOptions = useMemo(() => {
    const providers = !loaded ? [] : directModels ? [...new Set(directModels.map(value => value.provider))]
      : (Object.keys(PROVIDER_MODELS) as Provider[]);
    const options = providers.filter(value => !['aglit', 'mock'].includes(value)).map(value => ({ value, label: providerDisplayLabel(value as Provider), icon: <ProviderIcon provider={value} /> }));
    if (loaded && result?.supportsProxySelection && result.proxyingEnabled) options.push({ value: 'model-proxy', label: 'Model Proxy', icon: <ProviderIcon provider="model-proxy" /> });
    return options;
  }, [loaded, directModels, result?.supportsProxySelection, result?.proxyingEnabled]);
  const accountOptions = (accounts ?? []).filter(account => account.available && account.models.length && (useModelProxy ||
    account.kind === 'local' && !account.id.startsWith('local:pool:') && account.models.some(value => value.provider === provider)));
  const account = accountOptions.find(value => value.id === connectionId) ?? (!connectionId && accountOptions.length === 1 ? accountOptions[0] : undefined);
  const availableModels = !loaded ? [] : account ? account.models.filter(value => useModelProxy || value.provider === provider)
    : accounts ? [] : catalog ? catalog.models.filter(value => value.provider === provider) : getProviderModels(provider).map(value => ({ ...value, provider: provider! }));
  const modelOptions = availableModels.map(value => ({ value: value.id, label: value.name ?? value.id }));
  const valid = Boolean(loaded && failure !== scope && (!useModelProxy || result?.proxyingEnabled) &&
    (!accounts || account) && modelOptions.some(value => value.value === model));
  useEffect(() => { onValidityChange?.(valid); }, [valid, onValidityChange]);
  const buttonClassName = `w-full text-xs ${appearance === 'light' ? '!border-neutral-200 !bg-none !bg-white !text-neutral-950' : ''}`;
  const labelClassName = `text-xs font-medium ${appearance === 'light' ? 'text-neutral-600' : 'text-slate-300'}`;
  return <div className="space-y-4">
    <label className="block space-y-1.5"><span className={labelClassName}>Provider</span>
      <GlassSelectMenu value={useModelProxy ? 'model-proxy' : provider} options={providerOptions} disabled={disabled || !loaded} ariaLabel="AI provider" placeholder="Select a provider" buttonClassName={buttonClassName}
        onChange={next => {
          onConnectionChange?.(null);
          onModelProxyChange?.(next === 'model-proxy');
          if (next !== 'model-proxy') onChange(next as Provider, '');
          else onChange(provider ?? 'codex', '');
        }} />
    </label>
    {accounts && <label className="block space-y-1.5"><span className={labelClassName}>Account</span>
      <GlassSelectMenu value={account?.id ?? null} options={accountOptions.map(value => ({ value: value.id, label: value.name }))}
        disabled={disabled || !loaded || !onConnectionChange} ariaLabel="Provider account" placeholder="Select an account" buttonClassName={buttonClassName}
        onChange={id => {
          const selected = accountOptions.find(value => value.id === id); if (!selected) return;
          onConnectionChange?.(id);
          const next = selected.models.find(value => useModelProxy || value.provider === provider);
          onChange((next?.provider ?? provider ?? 'codex') as Provider, next?.id ?? '');
        }} />
    </label>}
    <label className="block space-y-1.5"><span className={labelClassName}>Model</span>
      <GlassSelectMenu value={model || null} options={modelOptions} disabled={disabled || !loaded || !modelOptions.length} ariaLabel="AI model" placeholder="Select a model" buttonClassName={buttonClassName}
        onChange={id => { const selected = availableModels.find(value => value.id === id); if (selected) onChange(selected.provider as Provider, id); }} />
    </label>
    {result?.supportsProxySelection && !result.proxyingEnabled && <p className="text-xs text-neutral-500">Set up Model Proxy with <code>aglit models setup</code> to use a configured device or account pool.</p>}
    {showAccountControls && (localDesktop ? <div className="space-y-1.5">
      <button type="button" className="text-sm underline underline-offset-2" onClick={() => setAccountsOpen(true)}>Log in or switch provider account</button>
      <ProviderSetupDialog accountSetupOnly zIndex={100016} isOpen={accountsOpen} onClose={() => { setAccountsOpen(false); setAttempt(value => value + 1); }} />
    </div> : <p className="text-xs text-neutral-500">Add provider accounts in the desktop or mobile app on this mini computer.</p>)}
    {!loaded && failure !== scope && <p role="status" className="text-xs text-neutral-500">Checking available models…</p>}
    {failure === scope && <p role="alert" className="text-xs text-red-700">Couldn’t load models. <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Try again</button></p>}
    {loaded && !modelOptions.length && <p role="status" className="text-xs text-neutral-500">Choose a connected provider account to see its models.</p>}
  </div>;
}
