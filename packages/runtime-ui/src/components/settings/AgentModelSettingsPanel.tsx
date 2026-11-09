import { useAgentSettingsDeviceId } from './agent-settings-action';
import { modelProxyAction as executeModelProxyAction } from '../setup/model-proxy-action';
import { ExistingModelsLoginLink } from './ExistingModelsLoginLink';
import { AccountApiKeySettings } from '../setup/AdvancedApiKeySettings';
import { ProviderSetupDialog } from '../setup/ProviderSetupDialog';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { MobileProviderAccountSettings } from './MobileProviderAccountSettings';
import { isMobileNativeRuntimeView, mobileNativeRuntimeEmployeeId } from '../../api/private-native-runtime';
import type { ApiAgent } from '../../types/api';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

import { useEffect, useState } from 'react';
import { type Provider } from '@aglit-ai/types';
import { ProviderModelSelector } from './ProviderModelSelector';

function DesktopAgentModelsSettings({ employeeId, providerSettings }: {
  employeeId: string;
  providerSettings?: ApiAgent['providerSettings'];
}) {
  const deviceId = useAgentSettingsDeviceId();
  const modelProxyAction = (args: Parameters<typeof executeModelProxyAction>[0]) => executeModelProxyAction(args,deviceId);
  const [accountRevision, setAccountRevision] = useState(0);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const localDesktop = !deviceId && !getRemoteRuntime().enabled && typeof window !== 'undefined' && typeof (window as unknown as { electronAPI?: { invoke?: unknown } }).electronAPI?.invoke === 'function';
  const [provider, setProvider] = useState<Provider | null>(providerSettings?.chatProvider ?? null);
  const [useModelProxy,setUseModelProxy]=useState(providerSettings?.useModelProxy===true);
  const [connectionId, setConnectionId] = useState<string | null>(providerSettings?.chatEndpointId || null);
  const [accountSelectionSupported, setAccountSelectionSupported] = useState(false);
  const [model, setModel] = useState(providerSettings?.chatModel ?? '');
  const [attempt, setAttempt] = useState(0);
  const [proxySettingsSupported,setProxySettingsSupported]=useState(false);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [valid, setValid] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      current = false; controller.abort(); setError('Couldn’t load model settings. Try again.');
    }, 20000);
    setReady(false);
    setValid(false);
    setError(null);
    void modelProxyAction({model_action:'catalog',employee_id:employeeId}).then(({catalog_result:result}) => {
      if (!current) return;
      const savedModelProviders = [...new Set(result.catalog?.models.filter(value => value.id === result.settings.model).map(value => value.provider) ?? [])];
      setProvider((result.settings.provider ?? (savedModelProviders.length === 1 ? savedModelProviders[0] : null)) as Provider | null);
      setProxySettingsSupported(typeof result.proxyingEnabled==='boolean');
      setUseModelProxy(result.settings.useModelProxy===true);
      setModel(result.settings.model ?? '');
      setConnectionId(result.settings.connectionId ?? null);
      setAccountSelectionSupported(Array.isArray(result.accounts));
      setReady(true);
    }).catch(() => { if (current) setError('Couldn’t load model settings. Try again.'); })
      .finally(() => clearTimeout(timeout));
    return () => { current = false; clearTimeout(timeout); controller.abort(); };
  }, [employeeId, attempt]);

  const save = async () => {
    if (!ready || !valid || !provider || !model || saving) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const result = await modelProxyAction({model_action:'select',employee_id:employeeId,provider,model_id:model,
        ...(proxySettingsSupported?{use_model_proxy:useModelProxy}:{}),...(accountSelectionSupported?{connection_id:connectionId}:{})});
      if (!result.success) throw new Error('Couldn’t save model settings.');
      const { catalog_result: confirmed } = await modelProxyAction({model_action:'catalog',employee_id:employeeId});
      if (!confirmed?.success || confirmed.settings.provider !== provider || confirmed.settings.model !== model ||
          proxySettingsSupported && (confirmed.settings.useModelProxy === true) !== useModelProxy ||
          accountSelectionSupported && (confirmed.settings.connectionId ?? null) !== (connectionId ?? null)) {
        throw new Error('Model settings could not be confirmed. Reopen settings to check the saved selection.');
      }
      setMessage('Model saved for chats.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Couldn’t save model settings.');
    } finally {
      setSaving(false);
    }
  };

  return <div className="space-y-5">
    <p className="text-sm text-neutral-500">Choose the provider and model for chats. <ExistingModelsLoginLink /></p>
    <ProviderModelSelector key={accountRevision} employeeId={employeeId} provider={provider} model={model}
      connectionId={connectionId} onConnectionChange={setConnectionId}
      apiKeyControls={<AccountApiKeySettings key={provider} provider={provider} model={model} appearance="light" disabled={saving}
        onSaved={() => { setAccountRevision(value => value + 1); setAttempt(value => value + 1); }} />}
      showAccountControls={false} appearance="light" useModelProxy={useModelProxy} onModelProxyChange={setUseModelProxy} disabled={!ready || saving} onValidityChange={setValid} onChange={(nextProvider, nextModel) => {
        setProvider(nextProvider); setModel(nextModel); setMessage(null);
      }} />
    {!ready && !error && <p role="status">Loading model settings…</p>}
    {error && <div role="alert" className="text-sm text-red-700">{error} {!ready && <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Try again</button>}</div>}
    {message && <p role="status" className="text-sm text-neutral-600">{message}</p>}
    <div className="flex flex-wrap items-center gap-3">
    {localDesktop && <button type="button" className="rounded-xl border border-neutral-200 px-4 py-2 text-sm" onClick={() => setAccountsOpen(true)}>Switch account</button>}
    <button type="button" className={customerSetupPrimaryButton} disabled={!ready || !valid || !provider || !model || saving}
      onClick={() => void save()}>{saving ? 'Saving…' : 'Save model'}</button>
    </div>
    {localDesktop && <ProviderSetupDialog accountSetupOnly initialProvider={provider === 'custom' ? undefined : provider ?? undefined} initialMode={provider === 'custom' ? 'custom' : 'builtin'} zIndex={100016} isOpen={accountsOpen} onClose={() => { setAccountsOpen(false); setAttempt(value => value + 1); }} />}
  </div>;
}

export function AgentModelsSettings(props: { employeeId: string; providerSettings?: ApiAgent['providerSettings'] }) {
  return isMobileNativeRuntimeView() && mobileNativeRuntimeEmployeeId() === props.employeeId
    ? <MobileProviderAccountSettings employeeId={props.employeeId} />
    : <DesktopAgentModelsSettings {...props} />;
}
