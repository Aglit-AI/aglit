import type { ApiAgent } from '../../types/api';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

import { useEffect, useState } from 'react';
import { RuntimeApiEndpoint, type Provider } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';
import { ProviderModelSelector } from './ProviderModelSelector';

export function AgentModelsSettings({ agentId, providerSettings }: {
  agentId: string;
  providerSettings?: ApiAgent['providerSettings'];
}) {
  const [provider, setProvider] = useState<Provider | null>(providerSettings?.chatProvider ?? null);
  const [useModelProxy,setUseModelProxy]=useState(providerSettings?.useModelProxy===true||providerSettings?.chatProvider==='aglit');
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
    const timeout = setTimeout(() => controller.abort(), 12000);
    setReady(false);
    setValid(false);
    setError(null);
    void getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_MODEL_CATALOG, {
      input: { agentId }, cache: 'no-store', transport: 'http', signal: controller.signal,
    }).then(result => {
      if (!current) return;
      setProvider(result.settings.provider as Provider | null);
      setProxySettingsSupported(typeof result.proxyingEnabled==='boolean');
      setUseModelProxy(result.settings.useModelProxy===true);
      setModel(result.settings.model ?? '');
      setReady(true);
    }).catch(() => { if (current) setError('Couldn’t load model settings. Try again.'); })
      .finally(() => clearTimeout(timeout));
    return () => { current = false; clearTimeout(timeout); controller.abort(); };
  }, [agentId, attempt]);

  const save = async () => {
    if (!ready || !valid || !provider || !model || saving) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.UPDATE_AGENT_MODEL_SELECTION, {
        input: { agentId, provider, model, ...(proxySettingsSupported?{useModelProxy}:{}) }, transport: 'http', signal: AbortSignal.timeout(12000),
      });
      if (!result.success) throw new Error('Couldn’t save model settings.');
      setMessage('Model saved for new chats.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Couldn’t save model settings.');
    } finally {
      setSaving(false);
    }
  };

  return <div className="space-y-5">
    <p className="text-sm text-neutral-500">Choose the provider and model for new chats.</p>
    {ready ? <ProviderModelSelector agentId={agentId} provider={provider} model={model}
      appearance="light" useModelProxy={useModelProxy} onModelProxyChange={setUseModelProxy} disabled={saving} onValidityChange={setValid} onChange={(nextProvider, nextModel) => {
        setProvider(nextProvider); setModel(nextModel); setMessage(null);
      }} /> : !error && <p role="status">Loading model settings…</p>}
    {error && <div role="alert" className="text-sm text-red-700">{error} {!ready && <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Try again</button>}</div>}
    {message && <p role="status" className="text-sm text-neutral-600">{message}</p>}
    <button type="button" className={customerSetupPrimaryButton} disabled={!ready || !valid || !provider || !model || saving}
      onClick={() => void save()}>{saving ? 'Saving…' : 'Save model'}</button>
  </div>;
}
