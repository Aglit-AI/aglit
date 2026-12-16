import { useAgentSettingsDeviceId } from './agent-settings-action';
import { modelAccountDisplayName } from '../../config/modelAccountPrivacy';
import { modelProxyAction as executeModelProxyAction } from '../setup/model-proxy-action';
import { customerOAuthUnsupportedProviders } from '../../../../host-setup-shared/src/contracts/customer-oauth-account';
import { CustomerProviderModelSelection } from '../../../../host-setup-shared/src/ui/CustomerProviderModelSelection';
import { useEffect, useState, type ReactNode } from 'react';
import { providerDisplayLabel, type Provider, type RuntimeApi } from '@aglit-ai/types';
import { isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { customerProviderLabels } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';
import { useSettingsStore } from '../../stores/settingsStore';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { useAuth } from '../../hooks/useAuth';
import { useDocumentVisibility } from '../../hooks/useDocumentVisibility';
import { AccountApiKeySettings } from '../setup/AdvancedApiKeySettings';
import { ProviderIcon } from './ProviderIcon';

type Catalog = { models: { id: string; name: string; provider: string }[]; defaultModel: string | null };
type Account = RuntimeApi.ModelConnectionSnapshot['connections'][number];

const isAccountPool = (account: Account): boolean =>
  (account.source_connection_id ?? account.id).startsWith('local:team-pool:');

function defaultAccountPool(accounts: Account[], provider: string | null): Account | undefined {
  const pools = accounts.filter(account => isAccountPool(account) &&
    (!provider || account.models.some(model => model.provider === provider)));
  return pools.find(account => account.kind === 'local') ?? pools[0];
}
interface Props {
  employeeId: string; provider: Provider | null; model: string; onChange(provider: Provider, model: string): void;
  connectionId?: string | null; onConnectionChange?(id: string | null): void;
  showAccountControls?: boolean; disabled?: boolean; appearance?: 'light' | 'dark'; onValidityChange?(valid: boolean): void;
  apiKeyControls?: (onClose: () => void) => ReactNode; apiKeyDisabled?: boolean;
  useModelProxy?: boolean; onModelProxyChange?(enabled: boolean): void;
}
export function ProviderModelSelector({ employeeId, provider, model, onChange, connectionId = null, onConnectionChange,
  disabled = false, appearance = 'dark', onValidityChange, useModelProxy = true, onModelProxyChange, showAccountControls = true, apiKeyControls, apiKeyDisabled = false }: Props) {
  const { user } = useAuth();
  const visible = useDocumentVisibility();
  const settingsDeviceId = useAgentSettingsDeviceId();
  const modelProxyAction = (args: Parameters<typeof executeModelProxyAction>[0]) => executeModelProxyAction(args,settingsDeviceId,employeeId);
  const settingsOpen = useSettingsStore(state => state.isOpen);
  const routeDeviceId = useRemoteScopeStore(state => state.deviceId), epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const deviceId = settingsDeviceId ?? routeDeviceId;
  // The account editor writes to the routed computer. A settings dialog can
  // target a different one, even while the user stays in the original chat.
  const canAddApiKey = deviceId === routeDeviceId &&
    Boolean(apiKeyControls || showAccountControls && !isMobileNativeRuntimeView());
  const keyEditorScope = JSON.stringify([employeeId, deviceId, epoch, user?.id ?? user?.email ?? null]);
  const [keyEditor, setKeyEditor] = useState<string | null>(null);
  const addingApiKey = canAddApiKey && keyEditor === keyEditorScope;
  const [attempt, setAttempt] = useState(0), [failure, setFailure] = useState<string | null>(null);
  // The catalog includes every account. Choosing one is local selection, not
  // another discovery request (which can wait for offline peer computers).
  const scope = JSON.stringify([employeeId, deviceId, epoch, attempt, settingsOpen, user?.id ?? user?.email ?? null]);
  const [result, setResult] = useState<{ scope: string; catalog: Catalog | null; accounts?: Account[]; proxyingEnabled: boolean; selectionUsesModelProxy: boolean; localProxyId?: string; complete: boolean } | null>(null);
  const loaded = result?.scope === scope, catalog = loaded ? result.catalog : null;
  useEffect(() => {
    if (!visible) return;
    let refresh: ReturnType<typeof setTimeout>;
    let deadline: ReturnType<typeof setTimeout>;
    let current: AbortController;
    let disposed = false;
    const load = async () => {
      const controller = new AbortController();
      current = controller;
      deadline = setTimeout(() => { setFailure(scope); controller.abort(); }, 20_000);
      const read = async (localOnly: boolean) => {
        const response = await modelProxyAction({
          model_action: 'catalog', employee_id: employeeId, ...(localOnly ? { local_only: true } : {}),
        });
        const value = response.catalog_result;
        if (!value?.success || value.catalog && !Array.isArray(value.catalog.models)) throw Error('Invalid catalog');
        if (controller.signal.aborted || disposed) return;
        const next = { scope, catalog: value.catalog, accounts: value.accounts,
          localProxyId: value.settings?.connectionId ?? undefined,
          selectionUsesModelProxy: value.settings?.useModelProxy === true,
          proxyingEnabled: value.proxyingEnabled === true, complete: !localOnly };
        setResult(previous => localOnly && previous?.scope === scope && previous.complete ? previous : next);
      };
      // Older runtimes can reject the optional local catalog. Their full read still works.
      if (!isMobileNativeRuntimeView()) void read(true).catch(() => {});
      try {
        await read(false);
        if (!controller.signal.aborted) setFailure(null);
      } catch {
        if (!controller.signal.aborted) setFailure(scope);
      } finally {
        clearTimeout(deadline);
        if (!disposed) refresh = setTimeout(load, 60_000);
      }
    };
    setFailure(null);
    void load();
    return () => {
      disposed = true;
      current?.abort();
      clearTimeout(deadline);
      clearTimeout(refresh);
    };
  }, [employeeId, scope, visible]);
  const accounts = loaded ? result.accounts : undefined;
  const directModels = accounts ? accounts.filter(account => account.available).flatMap(account => account.models) : catalog?.models;
  const accountOptions = (accounts ?? []).filter(account => account.available && account.models.length);
  const providerPools = accountOptions.filter(value => isAccountPool(value) && value.models.some(model => model.provider === provider));
  const account = accountOptions.find(value => value.id === connectionId || value.connection_ids?.includes(connectionId ?? '')) ?? (!connectionId
    ? defaultAccountPool(accountOptions, provider) ??
      accountOptions.find(value => value.id === result?.localProxyId) ??
      accountOptions.find(value => value.models.some(candidate => candidate.provider === provider && candidate.id === model)) ??
      accountOptions.find(value => value.models.some(model => model.provider === provider)) ?? accountOptions[0]
    : undefined);
  const proxies = accountOptions;
  const providerModels = (directModels ?? []).filter(value => !customerOAuthUnsupportedProviders.some(provider => provider === value.provider));
  const providerOptions = [...new Set(providerModels.map(value => value.provider))].filter(value => !['aglit', 'mock'].includes(value)).map(id => ({
    id, label: id === 'custom' ? 'Custom' : customerProviderLabels[id as keyof typeof customerProviderLabels] ?? providerDisplayLabel(id as Provider),
    available: true, connected: true,
  }));
  const availableModels = !loaded ? [] : account ? account.models.filter(value => value.provider === provider)
    : accounts ? [] : catalog ? catalog.models.filter(value => value.provider === provider) : [];
  useEffect(() => {
    if (!loaded || disabled) return;
    if (account && account.id !== connectionId) onConnectionChange?.(account.id);
    const useBroker = account && isAccountPool(account)
      ? true : result?.selectionUsesModelProxy;
    if (account && useBroker !== undefined && useModelProxy !== useBroker) onModelProxyChange?.(useBroker);
    const sourceModels = (account?.models ?? (!accounts ? catalog?.models : []) ?? []).filter(value =>
      useModelProxy || !customerOAuthUnsupportedProviders.some(provider => provider === value.provider));
    if (sourceModels.some(value => value.provider === provider && value.id === model)) return;
    const providerAvailable = sourceModels.some(value => value.provider === provider);
    const recommended = sourceModels.find(value => value.id === catalog?.defaultModel &&
      (!providerAvailable || value.provider === provider));
    // Only use an admitted backend default; never invent access from a static model list.
    if (recommended) onChange(recommended.provider as Provider, recommended.id);
  }, [loaded, disabled, failure, scope, account, accounts, catalog, provider, model, useModelProxy, connectionId, onConnectionChange, onChange, onModelProxyChange]);
  const modelOptions = availableModels.map(value => ({ value: value.id, label: value.name ?? value.id }));
  const valid = Boolean(!addingApiKey && loaded && providerOptions.some(value => value.id === provider) && Boolean(result?.proxyingEnabled) &&
    (!accounts || account) && modelOptions.some(value => value.value === model));
  useEffect(() => { onValidityChange?.(valid); }, [valid, onValidityChange]);
  const labelClassName = `text-xs font-medium ${appearance === 'light' ? 'text-neutral-600' : 'text-slate-300'}`;
  return <div className="space-y-4">
    <CustomerProviderModelSelection providers={providerOptions} provider={provider}
      disabled={disabled || !loaded || addingApiKey} appearance={appearance} icon={id => <ProviderIcon provider={id} />}
      models={availableModels.map(value => ({ ...value, name: value.name ?? value.id }))} model={model}
      onModelChange={id => { const selected = availableModels.find(value => value.id === id); if (selected) onChange(selected.provider as Provider, id); }}
      onProviderChange={id => {
        const local = (accounts ?? []).find(value => value.kind === 'local' && value.available && value.models.some(model => model.provider === id));
        const proxy = proxies.find(value => value.id === connectionId && value.models.some(model => model.provider === id)) ??
          proxies.find(value => value.models.some(model => model.provider === id));
        const current = accountOptions.find(value => value.id === connectionId && value.models.some(model => model.provider === id));
        const selected = current ?? defaultAccountPool(accountOptions, id) ?? (useModelProxy ? proxy ?? local : local ?? proxy);
        if (!selected && accounts) return;
        onModelProxyChange?.(Boolean(selected));
        onConnectionChange?.(selected?.id ?? null);
        const next = (selected?.models ?? directModels ?? []).find(value => value.provider === id);
        onChange(id as Provider, selected?.models.some(value => value.provider === id && value.id === model) ? model : next?.id ?? '');
      }}>
    <div className="space-y-2" role="group" aria-label="Account"><label className="block space-y-1.5"><span className={labelClassName}>Account</span>
      <select value={addingApiKey ? '__add_api_key__' : account?.id ?? ''} disabled={canAddApiKey ? apiKeyDisabled : disabled || !loaded || !onConnectionChange}
        aria-label="Provider account"
        className={'block w-full rounded-xl border px-3 py-2 text-sm ' + (appearance === 'light' ? 'border-neutral-200 bg-white text-neutral-950' : 'border-slate-600 bg-slate-900 text-slate-100')}
        onChange={event => {
          const id = event.target.value;
          if (id === '__add_api_key__') { if (canAddApiKey) setKeyEditor(keyEditorScope); return; }
          setKeyEditor(null);
          const selected = accountOptions.find(value => value.id === id); if (!selected) return;
          const proxy = true;
          onModelProxyChange?.(proxy);
          onConnectionChange?.(id);
          const next = selected.models.find(value => value.provider === provider && value.id === model) ??
            selected.models.find(value => value.provider === provider) ?? selected.models[0];
          onChange((next?.provider ?? provider ?? 'codex') as Provider, next?.id ?? '');
        }}>
        {canAddApiKey && <option value="__add_api_key__">Add API key…</option>}
        <option value="" disabled>Select an account</option>
        {[...new Map([...(account ? [account] : []), ...accountOptions].map(value => [value.id, value])).values()]
          .filter(value => value.models.some(model => model.provider === provider))
          .map((value, index) => <option key={value.id} value={value.id}>{isAccountPool(value)
            ? `Model Account Pool${providerPools.length > 1 ? ` · ${modelAccountDisplayName(value.name, index)}` : ''}`
            : modelAccountDisplayName(value.name, index)}</option>)}
      </select>
    </label>
    {!addingApiKey && account?.available && account.native_voice === true && account.models.some(value => value.provider === provider) &&
      <p role="status" className={appearance === 'light' ? 'text-xs text-emerald-700' : 'text-xs text-emerald-300'}>Voice supported</p>}
    {addingApiKey && (apiKeyControls ? apiKeyControls(() => setKeyEditor(null)) :
      <AccountApiKeySettings appearance={appearance} provider={provider} model={model} disabled={apiKeyDisabled}
        onCancel={() => setKeyEditor(null)} onSaved={() => { setKeyEditor(null); setAttempt(value => value + 1); }} />)}
    </div>
    </CustomerProviderModelSelection>
    {!loaded && failure !== scope && <p role="status" className="text-xs text-neutral-500">Checking available models…</p>}
    {loaded && !result.complete && failure !== scope && <p role="status" className="text-xs text-neutral-500">Checking other computers for models…</p>}
    {failure === scope && <p role="alert" className="text-xs text-red-700">{loaded ? 'Couldn’t finish model discovery.' : 'Couldn’t load models.'} <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Try again</button></p>}
    {loaded && result.complete && !modelOptions.length && <p role="status" className="text-xs text-neutral-500">Choose a connected provider account to see its models.</p>}
  </div>;
}
