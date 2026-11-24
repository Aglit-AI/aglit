import { useAgentSettingsAction, useAgentSettingsDeviceId } from './agent-settings-action';
import { saveModelSelection } from '../setup/model-selection-persistence';
import { ExistingModelsLoginLink } from './ExistingModelsLoginLink';
import { AccountApiKeySettings } from '../setup/AdvancedApiKeySettings';
import { MobileProviderAccountSettings } from './MobileProviderAccountSettings';
import { isMobileNativeRuntimeView, mobileNativeRuntimeEmployeeId } from '../../api/private-native-runtime';
import type { ApiAgent } from '../../types/api';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';
import { getCustomerLocalSetupBridge, type CustomerLocalSetupState } from '../../../../host-setup-shared/src/ui/customerSetupBridge';
import { customerHostConfiguredEmployeeId } from '../../api/customer-host-transport';

import { useEffect, useRef, useState } from 'react';
import { DeviceProviderAccounts } from './DeviceProviderAccounts';
import { type Provider } from '@aglit-ai/types';
import { ProviderModelSelector } from './ProviderModelSelector';

function DesktopAgentModelsSettings({ employeeId, providerSettings }: {
  employeeId: string;
  providerSettings?: ApiAgent['providerSettings'];
}) {
  const deviceId = useAgentSettingsDeviceId();
  const agentSettingsAction = useAgentSettingsAction();
  const [accountRevision, setAccountRevision] = useState(0);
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
    void agentSettingsAction('overview',employeeId).then(({agent}) => {
      if (!current) return;
      const settings = agent.providerSettings;
      setProvider(settings?.chatProvider ?? null);
      setProxySettingsSupported(true);
      setUseModelProxy(settings?.useModelProxy === true);
      setModel(settings?.chatModel ?? '');
      setConnectionId(settings?.chatEndpointId || null);
      setAccountSelectionSupported(true);
      setReady(true);
    }).catch(() => { if (current) setError('Couldn’t load model settings. Try again.'); })
      .finally(() => clearTimeout(timeout));
    return () => { current = false; clearTimeout(timeout); controller.abort(); };
  }, [employeeId, attempt, agentSettingsAction]);

  const save = async () => {
    if (!ready || !valid || !provider || !model || saving) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await saveModelSelection(employeeId,{provider,model,
        ...(proxySettingsSupported ? {useModelProxy} : {}),
        ...(accountSelectionSupported ? {connectionId} : {})},deviceId);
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
      apiKeyDisabled={saving} apiKeyControls={onClose => <AccountApiKeySettings provider={provider} model={model} appearance="light" disabled={saving} onCancel={onClose}
        onSaved={() => { onClose(); setAccountRevision(value => value + 1); setAttempt(value => value + 1); }} />}
      showAccountControls={false} appearance="light" useModelProxy={useModelProxy} onModelProxyChange={setUseModelProxy} disabled={!ready || saving} onValidityChange={setValid} onChange={(nextProvider, nextModel) => {
        setProvider(nextProvider); setModel(nextModel); setMessage(null);
      }} />
    {!ready && !error && <p role="status">Loading model settings…</p>}
    {error && <div role="alert" className="text-sm text-red-700">{error} {!ready && <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Try again</button>}</div>}
    {message && <p role="status" className="text-sm text-neutral-600">{message}</p>}
    <div className="flex flex-wrap items-center gap-3">
    <button type="button" className={customerSetupPrimaryButton} disabled={!ready || !valid || !provider || !model || saving}
      onClick={() => void save()}>{saving ? 'Saving…' : 'Save model'}</button>
    </div>
  </div>;
}

function HostModelSignIn({ employeeId }: { employeeId: string }) {
  const deviceId = useAgentSettingsDeviceId();
  const [bridge] = useState(getCustomerLocalSetupBridge);
  const ownsTarget = customerHostConfiguredEmployeeId() === employeeId && (!deviceId || deviceId === `agent:${employeeId}`);
  const [state, setState] = useState<CustomerLocalSetupState>();
  const liveScope = useRef<object | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!ownsTarget || !bridge?.oauthProvider) return;
    const scope = {};
    liveScope.current = scope;
    void bridge.getState().then(value => {
      if (liveScope.current === scope) setState(value);
    }).catch(() => {});
    return () => { liveScope.current = null; };
  }, [bridge, employeeId, ownsTarget]);

  if (!ownsTarget || !bridge?.oauthProvider || !state?.localSetupAvailable || state.vm.configuration?.employeeId !== employeeId) return null;
  const connect = async (provider: 'claude' | 'antigravity' | 'muse', label: string) => {
    const scope = liveScope.current;
    if (busy || !scope) return;
    setBusy(true); setMessage(''); setError('');
    try {
      const current = await bridge.getState();
      if (liveScope.current !== scope) return;
      if (!current.localSetupAvailable || customerHostConfiguredEmployeeId() !== employeeId || current.vm.configuration?.employeeId !== employeeId)
        throw Error('The selected mini computer changed. Reopen model setup.');
      const account = await bridge.oauthProvider!({ provider, mode: 'connect' });
      if (account.status !== 'connected') throw Error(`${label} sign-in did not complete.`);
      const updated = await bridge.getState();
      if (liveScope.current === scope) {
        setState(updated);
        setMessage(`${label} is signed in on this Host. Models appear in the picker when available on this mini computer.`);
      }
    } catch (failure) {
      if (liveScope.current === scope) setError(failure instanceof Error ? failure.message : `Couldn’t sign in to ${label}.`);
    } finally { if (liveScope.current === scope) setBusy(false); }
  };
  return <div className="space-y-2 border-b border-neutral-200 pb-4">
    <p className="text-sm font-medium">Sign in on this Host</p>
    <div className="flex flex-wrap gap-2">
      {([['claude', 'Claude'], ['antigravity', 'Google (Antigravity)'], ['muse', 'Muse']] as const).map(([provider, label]) => {
        const copy = state.vm.providerAccountCopies?.[provider];
        const connected = state.modelAccounts?.some(account => account.provider === provider && account.status === 'connected');
        return <button key={provider} type="button" className="rounded-lg border border-neutral-300 px-3 py-2 text-sm disabled:opacity-50"
          disabled={busy || connected || copy === 'copying' || copy === 'ready'} onClick={() => void connect(provider, label)}>
          {connected || copy === 'ready' ? `${label} connected` : `Sign in with ${label}`}
        </button>;
      })}
    </div>
    {busy && <p role="status" className="text-xs text-neutral-600">Complete provider sign-in on this Host…</p>}
    {message && <p role="status" className="text-xs text-neutral-600">{message}</p>}
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
  </div>;
}

export function AgentModelsSettings(props: { employeeId: string; providerSettings?: ApiAgent['providerSettings']; startWithLocalAccounts?: boolean;
  /** The target is not the computer this page is routed to, so route-scoped saves (API keys) do not apply. */
  remoteDevice?: boolean;
  /** Called once a remote computer has opened a provider sign-in page. */
  onRemoteSignInOpened?(provider: string): void }) {
  if (isMobileNativeRuntimeView() && mobileNativeRuntimeEmployeeId() === props.employeeId && !props.remoteDevice)
    return <MobileProviderAccountSettings employeeId={props.employeeId} startWithLocalAccounts={props.startWithLocalAccounts} />;
  if (props.startWithLocalAccounts) return <div className="space-y-4">
    <HostModelSignIn key={props.employeeId} employeeId={props.employeeId} />
    {customerHostConfiguredEmployeeId() !== props.employeeId && <DeviceProviderAccounts employeeId={props.employeeId} remote={Boolean(props.remoteDevice)}
      onRemoteSignInOpened={props.onRemoteSignInOpened} />}
    {/* API-key saves are scoped to the routed computer, so they are offered only there. */}
    {!props.remoteDevice && <details className="rounded-xl border border-[var(--aglit-line-soft)] px-4 py-3">
      <summary className="cursor-pointer text-sm font-medium">Use an API key instead</summary>
      <div className="mt-3"><AccountApiKeySettings appearance="light" /></div>
    </details>}
  </div>;
  return <DesktopAgentModelsSettings {...props} />;
}
