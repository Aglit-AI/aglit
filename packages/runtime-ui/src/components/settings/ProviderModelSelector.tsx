import { isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { ProviderSetupDialog } from '../setup/ProviderSetupDialog';
import { useEffect, useMemo, useState } from 'react';
import { RuntimeApiEndpoint, getProviderModels, providerDisplayLabel, type Provider, type RuntimeApi } from '@aglit-ai/types';
import { GlassSelectMenu } from '../shared/GlassSelectMenu';
import { CustomerSetupModelSelect, CustomerSetupProviderButton, customerProviderLabels } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';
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
  agentId: string; provider: Provider | null; model: string; onChange(provider: Provider, model: string): void;
  connectionId?: string | null; onConnectionChange?(id: string | null): void;
  showAccountControls?: boolean; disabled?: boolean; appearance?: 'light' | 'dark'; onValidityChange?(valid: boolean): void;
  useModelProxy?: boolean; onModelProxyChange?(enabled: boolean): void;
}
export function ProviderModelSelector({ agentId, provider, model, onChange, connectionId = null, onConnectionChange,
  disabled = false, appearance = 'dark', onValidityChange, useModelProxy = false, onModelProxyChange, showAccountControls = true }: Props) {
  const { user } = useAuth();
  const [proxyOpen, setProxyOpen] = useState(false);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const localDesktop = !getRemoteRuntime().enabled && typeof window !== 'undefined' && typeof (window as unknown as { electronAPI?: { invoke?: unknown } }).electronAPI?.invoke === 'function';
  const settingsOpen = useSettingsStore(state => state.isOpen);
  const deviceId = useRemoteScopeStore(state => state.deviceId), epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const [attempt, setAttempt] = useState(0), [failure, setFailure] = useState<string | null>(null);
  const scope = JSON.stringify([agentId, deviceId, epoch, attempt, useModelProxy, settingsOpen, user?.id ?? user?.email ?? null]);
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
    const providers = [...new Set([...Object.keys(customerProviderLabels), 'custom', ...(directModels ?? []).map(value => value.provider)])];
    return providers.filter(value => !['aglit', 'mock'].includes(value)).map(value => ({ value,
      label: value === 'custom' ? 'Custom' : customerProviderLabels[value as keyof typeof customerProviderLabels] ?? providerDisplayLabel(value as Provider),
      icon: <ProviderIcon provider={value} /> }));
  }, [directModels]);
  const accountOptions = (accounts ?? []).filter(account => account.available && account.models.length && (
    account.kind === 'local' && !account.id.startsWith('local:pool:') && account.models.some(value => value.provider === provider) ||
    result?.proxyingEnabled && onModelProxyChange && (account.kind === 'remote' || account.id.startsWith('local:pool:'))));
  const selectedAccountOptions = accountOptions.filter(value => useModelProxy || value.kind === 'local' && !value.id.startsWith('local:pool:'));
  const account = selectedAccountOptions.find(value => value.id === connectionId) ?? (!connectionId && selectedAccountOptions.length === 1 ? selectedAccountOptions[0] : undefined);
  const firstProxy = user && result?.proxyingEnabled ? (accounts ?? []).find(value => (value.kind === 'remote' || value.id.startsWith('local:pool:')) && value.available && value.models.length > 0) : undefined;
  const providerAvailability = useModelProxy && account ? account : firstProxy;
  const availableModels = !loaded ? [] : account ? account.models.filter(value => value.provider === provider)
    : accounts ? [] : catalog ? catalog.models.filter(value => value.provider === provider) : getProviderModels(provider).map(value => ({ ...value, provider: provider! }));
  const modelOptions = availableModels.map(value => ({ value: value.id, label: value.name ?? value.id }));
  const valid = Boolean(loaded && failure !== scope && (!useModelProxy || result?.proxyingEnabled) &&
    (!accounts || account) && modelOptions.some(value => value.value === model));
  useEffect(() => { onValidityChange?.(valid); }, [valid, onValidityChange]);
  const buttonClassName = `w-full text-xs ${appearance === 'light' ? '!border-neutral-200 !bg-none !bg-white !text-neutral-950' : ''}`;
  const labelClassName = `text-xs font-medium ${appearance === 'light' ? 'text-neutral-600' : 'text-slate-300'}`;
  return <div className="space-y-4">
    <fieldset className="space-y-2">
      <legend className="sr-only">Provider</legend>
      <div role="radiogroup" aria-label="AI provider" className="flex flex-nowrap gap-2 overflow-x-auto pb-2 pt-3">
        {providerOptions.map(option => <div key={option.value} className="w-28 shrink-0 [&>button]:w-full"><CustomerSetupProviderButton id={option.value} label={option.label}
          icon={option.icon} appearance={appearance} selected={provider === option.value}
          connected={Boolean((providerAvailability?.models ?? directModels)?.some(value => value.provider === option.value))}
          unsupported={Boolean(option.value !== 'custom' && providerAvailability && !providerAvailability.models.some(value => value.provider === option.value))}
          unavailableLabel={option.value !== 'custom' && providerAvailability && !providerAvailability.models.some(value => value.provider === option.value) ? 'Unavailable' : undefined}
          accountSetupRequired={false} disabled={disabled || !loaded}
          onSelect={() => {
            const proxy = option.value !== 'custom' && onModelProxyChange && onConnectionChange ? firstProxy : undefined;
            if (proxy) {
              const next = proxy.models.find(value => value.provider === option.value);
              onModelProxyChange?.(true);
              onConnectionChange?.(proxy.id);
              onChange(option.value as Provider, next?.id ?? '');
              return;
            }
            if (!useModelProxy && option.value === provider) return;
            onConnectionChange?.(null);
            onModelProxyChange?.(false);
            onChange(option.value as Provider, '');
          }} /></div>)}
      </div>
    </fieldset>
    {accounts && <label className="block space-y-1.5"><span className={labelClassName}>Account</span>
      <GlassSelectMenu value={account?.id ?? null} options={accountOptions.map(value => ({ value: value.id, label: value.kind === 'remote' ? `Proxy through ${value.name}` : value.id.startsWith('local:pool:') ? `Account pool: ${value.name}` : value.name }))}
        disabled={disabled || !loaded || !onConnectionChange} ariaLabel="Provider account" placeholder="Select an account" buttonClassName={buttonClassName}
        onChange={id => {
          const selected = accountOptions.find(value => value.id === id); if (!selected) return;
          const proxy = selected.kind === 'remote' || selected.id.startsWith('local:pool:');
          onModelProxyChange?.(proxy);
          onConnectionChange?.(id);
          const next = selected.models.find(value => proxy || value.provider === provider);
          onChange((next?.provider ?? provider ?? 'codex') as Provider, next?.id ?? '');
        }} />
    </label>}
    <p role="status" className="text-xs text-neutral-500">{!loaded ? 'Checking voice eligibility…'
      : !account ? 'Choose an account to check voice eligibility.'
      : account.native_voice === true && account.available ? 'Voice available with this account.'
      : 'Voice unavailable with this account.'}</p>
    <CustomerSetupModelSelect fullWidth appearance={appearance} value={model} disabled={disabled || !loaded || !modelOptions.length}
      onChange={id => { const selected = availableModels.find(value => value.id === id); if (selected) onChange(selected.provider as Provider, id); }}>
      <option value="">Select a model</option>
      {modelOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </CustomerSetupModelSelect>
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
