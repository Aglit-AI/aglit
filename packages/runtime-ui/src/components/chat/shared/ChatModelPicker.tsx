import { Check, ChevronDown, Plus, Search } from 'lucide-react';
import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { buildEmployeeChatPath, PROVIDER_REASONING_EFFORTS, normalizeProviderReasoningEffort, providerDisplayLabel, type Provider, type ProviderModelSettings, type RuntimeApi } from '@aglit-ai/types';
import { resolveModelExecutionSelection } from '@aglit-ai/runtime-api/provider/account-model';
import { modelAccountDisplayName } from '../../../config/modelAccountPrivacy';
import { DEFAULT_CHAT_PROVIDER, isProviderDefaultModelSelection } from '@aglit-ai/types';
import { modelProxyAction } from '../../setup/model-proxy-action';
import { AnchoredMenu } from '../../AnchoredMenu';
import { isMobileNativeRuntimeView, mobileNativeRuntimeDeviceId, mobileNativeRuntimeEmployeeId } from '../../../api/private-native-runtime';
import { invalidateChatReads } from '../../../api/chatReadCache';
import { customerHostConfiguredEmployeeId } from '../../../api/customer-host-transport';
import { isElectronDesktopContext } from '../../../config/electron-desktop-context';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { p1_chatTools } from '../../../generated/tool-client';
import { Dialog } from '../../Dialog';
import { uiText } from '../../layouts/typography';
import { navigateWithinApp } from '../../../utils/appNavigation';
import { EXPAND_DEVICE_DESKTOP_EVENT } from '../../../utils/deviceViewLaunchIntent';
import { AgentSettingsDeviceContext } from '../../settings/agent-settings-action';
import { retryTransientModuleLoad } from '../../../config/stale-chunk-recovery';
import { reportHandledError } from '../../../utils/handledErrors';
import { reportMobileWebViewRenderError } from '../../../utils/mobileWebViewRenderError';

const loadAgentModelsSettings = () => retryTransientModuleLoad(() => import('../../settings/AgentModelSettingsPanel'))
  .then(module => ({ default: module.AgentModelsSettings }));

/** A loading or rendering failure stays inside the setup dialog instead of replacing the app. */
class ModelSetupBoundary extends Component<{ children: ReactNode; onRetry(): void }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ModelSetup] Add accounts or models failed', error, info.componentStack);
    reportMobileWebViewRenderError(error, info);
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    // After an in-place update the previous build's files are gone; only a reload loads the new ones.
    const updated = error.name === 'ChunkLoadError' || /dynamically imported module|importing a module script failed|loading chunk/i.test(error.message);
    return <div className="space-y-3 text-sm">
      <p role="alert">{updated ? 'Aglit was updated. Reload to open account setup.' : 'Couldn’t open account setup. Please try again.'}</p>
      {!updated && error.message ? <p className="break-words text-xs text-[var(--aglit-color-secondary)]">{error.message}</p> : null}
      <button type="button" onClick={updated ? () => window.location.reload() : this.props.onRetry}
        className="rounded-xl bg-[var(--aglit-color-primary)] px-4 py-2 font-semibold text-[var(--aglit-color-on-primary)]">{updated ? 'Reload' : 'Try again'}</button>
    </div>;
  }
}

export function ModelAccountSetup({ employeeId, deviceId, remoteDevice, onRemoteSignInOpened }: {
  employeeId: string;
  deviceId?: string;
  remoteDevice: boolean;
  onRemoteSignInOpened: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const AgentModelsSettings = useMemo(() => lazy(loadAgentModelsSettings), [attempt]);
  return <AgentSettingsDeviceContext.Provider value={deviceId}>
    <ModelSetupBoundary key={attempt} onRetry={() => setAttempt(value => value + 1)}>
      <Suspense fallback={<p role="status">Loading model settings…</p>}>
        <AgentModelsSettings employeeId={employeeId} startWithLocalAccounts remoteDevice={remoteDevice}
          onRemoteSignInOpened={onRemoteSignInOpened} />
      </Suspense>
    </ModelSetupBoundary>
  </AgentSettingsDeviceContext.Provider>;
}

export function openModelAccountSetupDesktop(employeeId: string, deviceId: string) {
  const url = new URL(buildEmployeeChatPath(employeeId), window.location.origin);
  url.searchParams.set('deviceId', deviceId);
  url.searchParams.set('desktopFullscreen', '1');
  const path = `${url.pathname}${url.search}`;
  window.setTimeout(() => {
    const expanded = !window.dispatchEvent(new CustomEvent(EXPAND_DEVICE_DESKTOP_EVENT,
      { cancelable: true, detail: { employeeId, deviceId } }));
    if (!expanded && !navigateWithinApp(path)) window.location.assign(path);
  }, 180);
}

export interface ChatModelPickerProps {
  employeeId: string;
  deviceId?: string | null;
  value?: ProviderModelSettings | null;
  defaults?: ProviderModelSettings | null;
  forReassignment?: boolean;
  disabled?: boolean;
  connectForCatalog?: () => Promise<void>;
  onChange: (value: ProviderModelSettings) => Promise<void>;
}

const modelKey = (provider?: string, model?: string, account?: string) =>
  model ? JSON.stringify([provider, model, account ?? '']) : '';

const isPhoneChat = (employeeId: string, deviceId?: string | null) =>
  isMobileNativeRuntimeView() && employeeId === mobileNativeRuntimeEmployeeId() &&
    (!deviceId || deviceId === mobileNativeRuntimeDeviceId());

export async function saveChatModelSelection(employeeId: string, deviceId: string | null | undefined, sessionId: string, selection: ProviderModelSettings) {
  // Older new-chat drafts can contain effort alone. Desktop merges omitted fields,
  // while the phone requires both strings to inherit the employee's model.
  const effortOnly = selection.reasoningEffort && selection.chatModel === undefined &&
    selection.chatEndpointId === undefined && !isPhoneChat(employeeId, deviceId);
  const result = await p1_chatTools.chat({
    action: 'set_provider_settings', employee_id: employeeId, session_id: sessionId,
    provider_settings: effortOnly ? { reasoningEffort: selection.reasoningEffort }
      : { chatModel: '', chatEndpointId: '', ...selection },
  }, 'Save chat model settings', { employeeId, deviceId: deviceId ?? undefined });
  if (!result.success || result.isError) throw new Error(result.error || 'Could not save chat model settings.');
  // The tool POST carries this ID in the body, outside path-based invalidation.
  // The next history read must see the model the runner just acknowledged.
  invalidateChatReads(sessionId);
}

const effortLabel = (effort: string) => effort === 'xhigh' ? 'Extra high' : effort.charAt(0).toUpperCase() + effort.slice(1);
function composerEffort(provider: string, props: Pick<ChatModelPickerProps, 'value' | 'defaults'>, data?: RuntimeApi.GetAgentModelCatalogOutput) {
  const supported = provider === 'codex' || props.value?.useModelProxy === true || (
    data?.proxyingEnabled === true && data.accounts?.some(account => account.available && account.models.some(model => model.provider === provider))
  );
  const effort = supported ? normalizeProviderReasoningEffort(props.value?.reasoningEffort)
    ?? normalizeProviderReasoningEffort(data?.settings?.defaultCodexReasoningEffort)
    ?? normalizeProviderReasoningEffort(props.defaults?.reasoningEffort) : null;
  return { supported, effort };
}

type ChatModelCatalogSnapshot = { scope: string; local?: RuntimeApi.GetAgentModelCatalogOutput; full?: RuntimeApi.GetAgentModelCatalogOutput; failed?: boolean; reason?: string; refreshedAt?: number };
// Display-only cache. Account, device and authorization epoch remain part of its identity;
// the backend still validates every model selection and inference request.
const chatModelCatalogCache = new Map<string, ChatModelCatalogSnapshot>();
const chatModelCatalogRequests = new Map<string, Promise<RuntimeApi.GetAgentModelCatalogOutput>>();
const catalogFreshForMs = 60_000;

function readPersistedCatalog(key: string | null): ChatModelCatalogSnapshot['full'] {
  if (!key) return undefined;
  try {
    const catalog = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    return catalog?.success === true ? catalog : undefined;
  } catch { return undefined; }
}

function useChatModelCatalog({ employeeId, deviceId, connectForCatalog }: ChatModelPickerProps, open = true) {
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const authReady = useRemoteScopeStore(state => state.authReady);
  const remoteEnabled = useRemoteScopeStore(state => state.enabled);
  const routeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const account = useRemoteScopeStore(state => state.activeContext?.authenticatedEmail);
  const connectionPending = remoteEnabled && !authReady;
  const scope = JSON.stringify([employeeId, deviceId, routeDeviceId, epoch, account]);
  // The last catalog for this exact account/employee/device is display-only, so it can render
  // while a switched employee's remote session is still connecting instead of showing "Loading…".
  const persistedKey = account ? `aglit.chat-model-catalog.v1:${JSON.stringify([account, employeeId, deviceId, routeDeviceId])}` : null;
  const persistedCatalog = useMemo(() => readPersistedCatalog(persistedKey), [persistedKey]);
  const [catalog, setCatalog] = useState<ChatModelCatalogSnapshot | undefined>(() => chatModelCatalogCache.get(scope));
  const [attempt, setAttempt] = useState(0);
  const canLoad = !connectionPending || (open && Boolean(connectForCatalog));
  const pickerOpen = useRef(open);
  pickerOpen.current = open;
  useEffect(() => {
    if (!canLoad) return;
    if (!attempt && !connectionPending && Date.now() - (chatModelCatalogCache.get(scope)?.refreshedAt ?? 0) < catalogFreshForMs) return;
    let active = true;
    const nativeMobile = isPhoneChat(employeeId, deviceId);
    const read = (localOnly: boolean) => {
      const key = JSON.stringify([scope, localOnly, nativeMobile]);
      let request = chatModelCatalogRequests.get(key);
      if (!request) {
        request = modelProxyAction({ model_action: 'catalog', employee_id: employeeId,
          ...(localOnly ? { local_only: true } : {}),
          ...(nativeMobile ? { use_model_proxy: false } : {}) }, deviceId ?? undefined).then(({ catalog_result: data }) => {
          if (!data?.success) throw new Error('Model catalog unavailable');
          return data;
        });
        chatModelCatalogRequests.set(key, request);
        const release = () => {
          if (chatModelCatalogRequests.get(key) === request) chatModelCatalogRequests.delete(key);
        };
        void request.then(release, release);
      }
      return request.then(data => {
        const snapshot = {
          ...chatModelCatalogCache.get(scope), scope,
          ...(localOnly ? { local: data } : { full: data, failed: false, reason: undefined, refreshedAt: Date.now() }),
        };
        if (!localOnly && persistedKey && active) {
          try { window.localStorage.setItem(persistedKey, JSON.stringify(data)); } catch {}
        }
        // Preserve completed reads across navigation; only the mounted picker updates state.
        chatModelCatalogCache.delete(scope);
        chatModelCatalogCache.set(scope, snapshot);
        while (chatModelCatalogCache.size > 32)
          chatModelCatalogCache.delete(chatModelCatalogCache.keys().next().value!);
        // A late local result can supply choices, but cannot clear a failed full read.
        if (active) setCatalog(previous => localOnly && previous?.scope === scope && previous.failed
          ? { ...previous, local: data }
          : snapshot);
      });
    };
    const readLocal = () => read(true).then(() => true, () => false);
    let stage: 'connection' | 'catalog' = 'connection';
    const load = async () => {
      const local = persistedCatalog || chatModelCatalogCache.get(scope)?.full ? null : readLocal();
      if (connectionPending) await connectForCatalog?.();
      if (!active) return;
      if (connectionPending) void local?.then(loaded => { if (active && !loaded) void readLocal(); });
      stage = 'catalog';
      await read(false);
    };
    void load().catch(failure => {
      // Say why the catalog failed; a bare "could not load" cannot be acted on.
      const reason = (failure instanceof Error ? failure.message : String(failure)).trim().slice(0, 300);
      console.error('[ChatModelPicker] Model catalog read failed', { employeeId, deviceId, nativeMobile, reason });
      reportHandledError('model_picker', reason, {
        employee: nativeMobile ? 'phone' : 'computer',
        catalog_stage: stage,
        picker_state: !active ? 'superseded' : pickerOpen.current ? 'open' : 'background',
      });
      if (active) setCatalog(previous => ({ ...(previous?.scope === scope ? previous : chatModelCatalogCache.get(scope)), scope, failed: true, reason }));
    });
    return () => { active = false; };
  }, [employeeId, deviceId, scope, attempt, connectionPending, connectForCatalog, canLoad, persistedKey, persistedCatalog]);

  const current = catalog?.scope === scope ? catalog : chatModelCatalogCache.get(scope);
  return {
    scope,
    data: current?.full ?? persistedCatalog ?? current?.local,
    connectionPending: connectionPending && !connectForCatalog,
    loading: !current?.full && !current?.failed,
    failed: current?.failed,
    reason: current?.reason,
    retry: () => {
      setCatalog(previous => ({ scope, local: previous?.scope === scope ? previous.local : undefined }));
      setAttempt(count => count + 1);
    },
    /** Re-reads in the background, keeping the current list until the new one arrives. */
    refresh: () => setAttempt(count => count + 1),
    refreshIfStale: () => {
      if (Date.now() - (current?.refreshedAt ?? 0) >= catalogFreshForMs) setAttempt(count => count + 1);
    },
  };
}

function hasExplicitModel(model?: string | null) {
  const id = model?.trim();
  return Boolean(id && !isProviderDefaultModelSelection(id) && !['auto', 'smart-auto', 'system'].includes(id));
}

function composerModel(
  { value, defaults, forReassignment }: Pick<ChatModelPickerProps, 'value' | 'defaults' | 'forReassignment'>,
  data?: RuntimeApi.GetAgentModelCatalogOutput,
) {
  const provider = forReassignment ? 'codex' : value?.chatProvider || data?.settings?.provider || defaults?.chatProvider || DEFAULT_CHAT_PROVIDER;
  const configured = (value?.chatModel || (!forReassignment && (data?.settings?.model || defaults?.chatModel)) || '').trim();
  if (hasExplicitModel(configured))
    return { provider, model: configured };
  // An automatic selection belongs to the active provider on the employee's account.
  const selected = data?.catalog;
  const listed = selected?.models?.some(entry => entry.provider === provider) ? selected.models :
    data?.accounts?.filter(account => account.available).flatMap(account => account.models) ?? [];
  if (!listed.some(entry => entry.provider === provider)) return { provider, model: undefined };
  return resolveModelExecutionSelection({ provider, catalog: { models: listed, defaultModel: selected?.defaultModel ?? null } });
}

export function ChatModelFields(props: ChatModelPickerProps) {
  const catalog = useChatModelCatalog(props);
  // The phone persists private settings before its history snapshot updates.
  // Keep the acknowledged choice for this open, session-keyed settings panel.
  const [saved, setSaved] = useState<ProviderModelSettings>();
  const phone = isPhoneChat(props.employeeId, props.deviceId);
  return <ChatModelFieldsContent {...props} catalog={catalog}
    value={phone && saved ? saved : props.value}
    onChange={async next => {
      await props.onChange(next);
      if (phone) setSaved(next);
    }} />;
}

// A guest can have one managed account and no account list. Its models and
// connection must stay together when the open picker freezes the catalog.
function managedCatalogConnection(data?: RuntimeApi.GetAgentModelCatalogOutput) {
  return data?.accounts === undefined && data?.settings?.useModelProxy === true &&
    data.proxyingEnabled === true ? data.settings.connectionId || undefined : undefined;
}

function ChatModelFieldsContent({ value, defaults, disabled, forReassignment, onChange, catalog, catalogNotice, onAddModels, onSelectionComplete }: ChatModelPickerProps & { catalog: ReturnType<typeof useChatModelCatalog>; catalogNotice?: string; onAddModels?: () => void; onSelectionComplete?: () => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  const modelList = useRef<HTMLDivElement>(null);
  const { data, connectionPending, loading, failed, reason, retry } = catalog;
  const selectableAccounts = (data?.accounts ?? []).filter(account => account.source_connection_id !== 'local:aglit-account-pool');
  const accountOptions = selectableAccounts.flatMap(account => account.models.map(model => ({
    key: modelKey(model.provider, model.id, account.id),
    provider: model.provider as Provider,
    model: model.id,
    label: model.name || model.id,
    accountName: account.name,
    accountId: account.id,
    aliases: account.connection_ids,
    local: account.kind === 'local',
    pool: (account.source_connection_id ?? account.id).startsWith('local:team-pool:'),
    useModelProxy: !account.id.startsWith('local:phone-oauth:'),
    available: account.available && data?.proxyingEnabled === true,
  })));
  const managedConnectionId = managedCatalogConnection(data);
  const directOptions = data?.accounts === undefined && (data?.settings?.useModelProxy === false || managedConnectionId)
    ? (data?.catalog?.models ?? []).map(model => ({
        key: modelKey(model.provider, model.id, managedConnectionId),
        provider: model.provider as Provider,
        model: model.id,
        label: model.name || model.id,
        accountName: managedConnectionId ? 'Account Pool' : 'Connected account',
        accountId: managedConnectionId ?? '',
        aliases: undefined,
        local: true,
        pool: Boolean(managedConnectionId),
        useModelProxy: Boolean(managedConnectionId),
        available: true,
      }))
    : [];
  const options = [...accountOptions, ...directOptions].filter(option => forReassignment ? option.provider === 'codex' : option.provider && !['mock', 'aglit'].includes(option.provider));
  const { provider, model: defaultModel } = composerModel({ value, defaults, forReassignment }, data);
  const { supported: showReasoning, effort: currentEffort } = composerEffort(provider, { value, defaults }, data);
  const currentModelKey = modelKey(provider, defaultModel);
  useEffect(() => {
    modelList.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [currentModelKey, data]);
  const save = async (next: ProviderModelSettings) => {
    setSaving(true);
    setError(undefined);
    try { await onChange(next); onSelectionComplete?.(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save chat model settings.'); }
    finally { setSaving(false); }
  };
  const selectClass = `block w-full min-w-0 rounded-md border border-neutral-300 bg-white px-2 py-1.5 ${uiText.body} text-neutral-950 disabled:opacity-60`;
  const selectModel = (nextKey: string) => {
    const selected = options.find(option => option.key === nextKey);
    if (selected?.available) {
      void save({ chatProvider: selected.provider, chatModel: selected.model,
        chatEndpointId: selected.accountId, useModelProxy: selected.useModelProxy,
        ...(selected.provider === provider && value?.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}) });
    } else if (!nextKey) void save({});
  };
  const accounts = options.filter(option => option.available && option.provider === provider && option.model === defaultModel);
  const selectedAccount = accounts.find(option => option.accountId === (value?.chatEndpointId ?? '') ||
    (value?.chatEndpointId && option.aliases?.includes(value.chatEndpointId)));
  const preferred = (choices: typeof options) => choices.find(option => option.local && option.pool) ??
    choices.find(option => option.pool) ?? choices.find(option => option.local) ?? choices[0];
  const explicitModel = hasExplicitModel(value?.chatModel);
  const selectedUnavailable = Boolean((explicitModel && !accounts.length) || (value?.chatEndpointId && !selectedAccount));
  const preferredAccount = selectedUnavailable ? undefined : selectedAccount ?? preferred(accounts);
  // An inherited model needs an exact account match before saving effort. Otherwise
  // the computer can run its catalog default in place of the model shown.
  const inheritModel = !forReassignment && !explicitModel;
  const effortDisabled = disabled || saving || (inheritModel && !preferredAccount);
  const selectEffort = (effort: string) => {
    if (effortDisabled) return;
    const reasoningEffort = normalizeProviderReasoningEffort(effort) ?? undefined;
    const pinned = inheritModel ? preferredAccount : undefined;
    void save(pinned ? { chatProvider: pinned.provider, chatModel: pinned.model, chatEndpointId: pinned.accountId,
      useModelProxy: pinned.useModelProxy, reasoningEffort } : { ...value, reasoningEffort });
  };
  const status = connectionPending ? <p role="status">Connect to this computer to load its account models.</p> :
    loading && !failed ? <p role="status">Loading account models…</p> : failed || !data ?
    <p role="status" className="break-words [overflow-wrap:anywhere]">
      {options.some(option => option.available) ? 'Showing available models. Could not refresh the full list.' : 'Could not load account models.'}
      {reason && <span className="block max-h-24 overflow-y-auto select-text">{reason}</span>}{' '}
      <button type="button" className="underline" onClick={retry}>Retry</button>
    </p> :
    !options.some(option => option.available) ? <p role="status">No models available right now. <button type="button" className="underline" onClick={retry}>Retry</button></p> : null;

  if (onAddModels) {
    const models = new Map<string, typeof options>();
    for (const option of options) {
      if (!option.available) continue;
      const id = modelKey(option.provider, option.model);
      const accounts = models.get(id);
      if (accounts) accounts.push(option);
      else models.set(id, [option]);
    }
    const selectedModelKey = currentModelKey;
    const poolCount = accounts.filter(option => option.pool).length;
    const search = query.trim().toLowerCase();
    const visibleModels = [...models].filter(([, [option]]) => `${option.label} ${option.model} ${providerDisplayLabel(option.provider)}`.toLowerCase().includes(search));
    // One small heading per provider, in first-seen order, so each row needs one line.
    const providerGroups = new Map<string, typeof visibleModels>();
    for (const entry of visibleModels) {
      const heading = providerDisplayLabel(entry[1][0].provider);
      const group = providerGroups.get(heading);
      if (group) group.push(entry); else providerGroups.set(heading, [entry]);
    }
    const secondaryText = 'text-[var(--aglit-color-secondary)]';
    const rowClass = `flex min-h-9 w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left ${uiText.control} hover:bg-[var(--aglit-color-raised)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 disabled:opacity-50`;
    return <div aria-busy={saving}>
      <div className="border-b border-[var(--aglit-line-soft)] p-1.5" role="group" aria-label="Model">
        {models.size > 7 ? <label className={`mx-2 my-1 flex items-center gap-2 border-b border-[var(--aglit-line-soft)] py-1.5 ${secondaryText}`}>
          <Search size={14} aria-hidden="true" />
          <input type="search" aria-label="Search models" placeholder="Search models" value={query}
            onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
            className={`w-full min-w-0 bg-transparent ${uiText.control} text-current outline-none placeholder:text-[var(--aglit-color-secondary)] focus-visible:ring-1 focus-visible:ring-ring`} />
        </label> : null}
        <div ref={modelList} className="max-h-[min(14rem,25dvh)] overflow-y-auto overscroll-contain">
          {forReassignment && <button type="button" className={rowClass} disabled={disabled || saving} aria-pressed={!value?.chatModel}
            onClick={() => void save({ reasoningEffort: value?.reasoningEffort })}>
            <span className="min-w-0 flex-1 truncate">Use employee settings</span>
            <Check size={15} className={`shrink-0 ${!value?.chatModel ? '' : 'invisible'}`} aria-hidden="true" />
          </button>}
          {selectedUnavailable && !search ? <div className={`${rowClass} ${secondaryText}`}>
            <span className="min-w-0 flex-1 truncate">{value?.chatModel}</span>
            <span className={`shrink-0 ${uiText.caption}`}>{loading ? 'Checking…' : 'Unavailable'}</span>
          </div> : null}
          {[...providerGroups].map(([heading, entries]) => <div key={heading} role="group" aria-label={heading}>
            <p className={`px-2 pb-0.5 pt-2 ${uiText.caption} font-medium ${secondaryText}`}>{heading}</p>
            {entries.map(([id, choices]) => <button type="button" key={id} className={rowClass.replace('min-h-9', 'min-h-8').replace('py-1.5', 'py-1')}
              aria-pressed={!selectedUnavailable && selectedModelKey === id} disabled={disabled || saving} onClick={() => {
                if (explicitModel && selectedModelKey === id && selectedAccount) { onSelectionComplete?.(); return; }
                selectModel((selectedModelKey === id && selectedAccount ? selectedAccount : preferred(choices)).key);
              }}>
              <span className="min-w-0 flex-1 truncate">{choices[0].label}</span>
              <Check size={15} className={`shrink-0 ${!selectedUnavailable && selectedModelKey === id ? '' : 'invisible'}`} aria-hidden="true" />
            </button>)}
          </div>)}
          {search && !visibleModels.length ? <p className={`px-2 py-3 ${uiText.caption} ${secondaryText}`}>No matching models.</p> : null}
        </div>
        {catalogNotice !== undefined ? <p role="status" className={`min-h-7 truncate px-2 py-1.5 ${uiText.caption} ${secondaryText}`}>{catalogNotice}</p> :
          status ? <div className={`px-2 py-1.5 ${uiText.caption} ${secondaryText}`}>{status}</div> : !models.size ? <p role="status" className={`px-2 py-1.5 ${uiText.caption} ${secondaryText}`}>No available models.</p> : null}
      </div>
      {showReasoning ? <div className="border-t border-[var(--aglit-line-soft)] px-3 py-2" role="group" aria-label="Reasoning effort">
        <p className={`mb-1 ${uiText.caption} font-medium ${secondaryText}`}>Reasoning effort</p>
        <div className="flex gap-0.5 overflow-x-auto whitespace-nowrap">
          {PROVIDER_REASONING_EFFORTS.map(effort => {
            const selected = currentEffort === effort;
            return <button type="button" key={effort} aria-pressed={selected} disabled={effortDisabled} onClick={() => selectEffort(effort)}
              className={`min-h-8 shrink-0 rounded-md px-1.5 ${uiText.caption} focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 disabled:opacity-50 ${selected ? 'bg-[var(--aglit-color-raised)] font-medium' : `${secondaryText} hover:bg-[var(--aglit-color-raised)]`}`}>
              {effortLabel(effort)}
            </button>;
          })}
        </div>
      </div> : null}
      {!forReassignment && accounts.length ? <details className={`px-3 py-2 ${uiText.caption}`}>
        <summary className="cursor-pointer text-[var(--aglit-color-secondary)]">Advanced</summary>
        {!forReassignment && accounts.length > 0 ? <label className="mt-2 flex items-center gap-2">
          <span className={secondaryText}>Account</span>
          <select className={`min-w-0 flex-1 rounded-md border border-[var(--aglit-line-soft)] bg-transparent px-2 py-1 ${uiText.control} text-current`} value={preferredAccount?.key ?? ''}
            disabled={disabled || saving} onChange={event => selectModel(event.target.value)}>
            {!preferredAccount ? <option value="" disabled>Account Pool</option> : null}
            {accounts.map((option, index) => <option key={option.key} value={option.key}>{option.pool && poolCount === 1 ? 'Account Pool' : modelAccountDisplayName(option.accountName, index)}</option>)}
          </select>
        </label> : null}
      </details> : null}
      {error ? <p role="alert" className={`px-3 pb-2 ${uiText.caption} text-red-600`}>{error}</p> : null}
      <div className="border-t border-[var(--aglit-line-soft)] p-1.5">
        <button type="button" className={rowClass} disabled={disabled || saving} onClick={onAddModels}>
          <Plus size={15} aria-hidden="true" /> Add accounts or models
        </button>
      </div>
    </div>;
  }

  const key = modelKey(value?.chatProvider, value?.chatModel, value?.chatEndpointId);
  return <div className="space-y-2 text-neutral-950" aria-busy={saving}>
    <label className="block space-y-1 text-xs font-medium">Model
      <select className={selectClass} value={key} disabled={disabled || saving}
        onChange={event => selectModel(event.target.value)}>
        <option value="">{defaultModel ? `${defaultModel} · Default` : 'Select model'}</option>
        {key && !options.some(option => option.key === key) ? <option value={key}>{value?.chatModel}</option> : null}
        {options.map((option, index) => <option key={option.key} value={option.key} disabled={!option.available}>
          {option.label} · {modelAccountDisplayName(option.accountName, index)}{option.available ? '' : ' (unavailable on this device)'}
        </option>)}
      </select>
    </label>
    {showReasoning ? <label className="block space-y-1 text-xs font-medium">Reasoning effort
      <select className={selectClass} value={currentEffort ?? ''} disabled={effortDisabled}
        onChange={event => selectEffort(event.target.value)}>
        {!currentEffort && <option value="" disabled hidden>Select effort</option>}
        {PROVIDER_REASONING_EFFORTS.map(effort => <option key={effort} value={effort}>{effortLabel(effort)}</option>)}
      </select>
    </label> : null}
    {status ? <div className="text-xs text-neutral-600">{status}</div> : null}
    {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
  </div>;
}

export function ChatModelPicker({ compact = false, inline = false, modelOnly = false, leadingControl, ...props }: ChatModelPickerProps & { compact?: boolean;
  /** The chip names the model alone, for a row that shows reasoning in its own control. */
  modelOnly?: boolean;
  /** The compact chip in normal flow, for a row of controls outside the chat input. */
  inline?: boolean; leadingControl?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [setupTarget, setSetupTarget] = useState<string | null>(null);
  const routeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const setupScope = JSON.stringify([props.employeeId, props.deviceId, routeDeviceId, epoch]);
  const setupMatchesRoute = isMobileNativeRuntimeView()
    ? props.employeeId === mobileNativeRuntimeEmployeeId() && (!props.deviceId || props.deviceId === mobileNativeRuntimeDeviceId())
    : !props.deviceId || props.deviceId === routeDeviceId || (!routeDeviceId
      && props.deviceId === `agent:${props.employeeId}` && customerHostConfiguredEmployeeId() === props.employeeId);
  const catalog = useChatModelCatalog(props, open);
  const [openCatalog, setOpenCatalog] = useState<{ scope: string; data: NonNullable<typeof catalog.data> }>();
  const pinned = open && openCatalog?.scope === catalog.scope ? openCatalog : undefined;
  const isVisibleProvider = (provider: string) => props.forReassignment ? provider === 'codex' : provider && !['mock', 'aglit'].includes(provider);
  const hasUsableModels = catalog.data?.accounts === undefined
    ? (catalog.data?.settings?.useModelProxy === false || managedCatalogConnection(catalog.data)) &&
      catalog.data?.catalog?.models?.some(model => isVisibleProvider(model.provider))
    : catalog.data.proxyingEnabled === true && catalog.data.accounts.some(account =>
      account.available && account.models.some(model => isVisibleProvider(model.provider)));
  if (open && !pinned && catalog.data && hasUsableModels) setOpenCatalog({ scope: catalog.scope, data: catalog.data });
  const displayedCatalog = pinned ? { ...catalog, data: pinned.data, loading: catalog.loading || pinned.data !== catalog.data } : catalog;
  const catalogNotice = pinned && !catalog.failed ? catalog.loading ? 'Loading more models…' :
    pinned.data !== catalog.data ? 'Reopen to see updated models.' : '' : undefined;
  const { provider, model } = composerModel(props, displayedCatalog.data);
  const modelLabel = model || (catalog.loading ? 'Loading…' : 'Choose model');
  const { effort } = composerEffort(provider, props, displayedCatalog.data);
  const effortText = effort ? effortLabel(effort) : undefined;
  const label = effortText ? `${modelLabel} · Reasoning: ${effortText}` : modelLabel;
  const trigger = useRef<HTMLButtonElement>(null);
  // After a remote sign-in hand-off, keep re-reading until that computer reports a
  // new account (or 10 minutes pass), so its models appear without reopening anything.
  const [awaitingAccount, setAwaitingAccount] = useState<{ known: string[]; until: number }>();
  const accountIds = (catalog.data?.accounts ?? []).filter(account => account.models.length > 0).map(account => account.id);
  const newAccount = awaitingAccount && accountIds.some(id => !awaitingAccount.known.includes(id));
  useEffect(() => {
    if (!awaitingAccount) return;
    if (newAccount || Date.now() > awaitingAccount.until) { setAwaitingAccount(undefined); return; }
    const timer = window.setTimeout(() => catalog.refresh(), 5000);
    return () => window.clearTimeout(timer);
  }, [awaitingAccount, newAccount, catalog.data]);
  const close = (restoreFocus = true) => {
    setOpen(false);
    setOpenCatalog(undefined);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };
  return <div className={compact
    ? `absolute bottom-full right-0 z-40 flex max-w-full items-center gap-1 pb-1 ${open || setupTarget !== null ? '' : 'invisible group-focus-within/model-shortcut:visible'}`
    : 'relative min-w-0'}>
    {compact ? leadingControl : null}
    <button ref={trigger} type="button" disabled={props.disabled} aria-expanded={open}
      aria-label={`${props.forReassignment ? 'Reassignment' : 'Chat'} model and reasoning effort: ${label}`} title={label}
      className={`flex items-center gap-1 whitespace-nowrap rounded-md ${uiText.caption} font-medium text-current focus-visible:outline focus-visible:outline-2 ${compact || inline ? 'h-8 min-w-0 max-w-52 border border-[var(--aglit-line-soft)] bg-white px-2 shadow-sm hover:bg-neutral-100 aria-expanded:bg-neutral-100 dark:bg-neutral-900 dark:hover:bg-neutral-800 dark:aria-expanded:bg-neutral-800' : 'h-10 max-w-36 px-1 hover:bg-neutral-500/10 aria-expanded:bg-neutral-500/10'}`}
      onPointerDown={compact ? event => { if (event.button === 0) event.preventDefault(); } : undefined}
      onClick={() => {
        // Accounts signed in on that computer since the last read (e.g. after the
        // desktop hand-off) appear when the picker reopens.
        if (open) { close(); return; }
        // An empty discovery during phone startup can predate pairing readiness.
        // Retry on explicit open without polling idle phones.
        if (!hasUsableModels && !catalog.loading && !catalog.connectionPending) catalog.retry();
        else if (catalog.data) catalog.refreshIfStale();
        setOpen(true);
      }}>
      <span className="min-w-0 truncate">{modelLabel}</span>
      {effortText && !modelOnly && <span className="shrink-0 opacity-65">{effortText}</span>}
      <ChevronDown size={14} className="shrink-0" aria-hidden="true" />
    </button>
    <AnchoredMenu isOpen={open} onClose={close} anchorRef={trigger} side="top" align={compact ? 'end' : 'start'}
      mobilePresentation="popover" widthClassName="w-[min(18rem,calc(100vw-3rem))]" className="aglit-model-menu" bodyClassName="p-0">
      <ChatModelFieldsContent {...props} catalog={displayedCatalog} catalogNotice={catalogNotice} onSelectionComplete={close} onAddModels={() => { close(); setSetupTarget(setupScope); }} />
    </AnchoredMenu>
    {setupTarget !== null ? <Dialog isOpen title="Add accounts or models" maxWidth="lg" zIndex={100016} showHeaderIcon={false}
      className="bg-white text-neutral-950" contentClassName="bg-white text-neutral-950"
      onClose={() => { setSetupTarget(null); catalog.retry(); close(); }}>
      <div className="p-5">
        {setupTarget === setupScope ? <ModelAccountSetup employeeId={props.employeeId} deviceId={props.deviceId ?? routeDeviceId ?? undefined}
          remoteDevice={!setupMatchesRoute || (!isMobileNativeRuntimeView() && !isElectronDesktopContext())}
          onRemoteSignInOpened={() => {
            const deviceId = props.deviceId ?? routeDeviceId;
            setAwaitingAccount({ known: accountIds, until: Date.now() + 600_000 });
            setSetupTarget(null); catalog.retry(); close();
            if (deviceId) openModelAccountSetupDesktop(props.employeeId, deviceId);
          }} /> : <p role="status">The selected computer changed. Reopen this to add accounts or models.</p>}
      </div>
    </Dialog> : null}
  </div>;
}
