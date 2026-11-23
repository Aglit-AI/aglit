import { useState } from 'react';
import type { Provider } from '@aglit-ai/types';
import { createCustomEndpointState, modelCatalogUrl, readEndpointModels } from './custom-endpoint-config';
import { saveCustomChatEndpoint } from './save-custom-chat-endpoint';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';

const endpoints = {
  codex: { name: 'OpenAI', url: 'https://api.openai.com/v1' },
  grok: { name: 'Grok', url: 'https://api.x.ai/v1' },
};

export function AccountApiKeySettings({ disabled = false, appearance = 'dark', provider, model, onSaved, onCancel }: {
  disabled?: boolean; appearance?: 'light' | 'dark'; provider?: Provider | null; model?: string; onSaved?(): void; onCancel?(): void;
}) {
  const [apiProvider, setApiProvider] = useState<'codex' | 'grok'>(provider === 'grok' ? 'grok' : 'codex');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const endpoint = endpoints[apiProvider];
  const save = async () => {
    if (!endpoint || !apiKey.trim() || saving || disabled) return;
    const scope = useRemoteScopeStore.getState();
    const scopeChanged = () => {
      const current = useRemoteScopeStore.getState();
      return current.cacheEpoch !== scope.cacheEpoch || current.deviceId !== scope.deviceId;
    };
    const scopeMessage = 'The selected computer changed. Reopen setup on the intended computer.';
    const assertCurrent = () => {
      if (scopeChanged()) throw new Error(scopeMessage);
    };
    setSaving(true); setError(null); setSaved(false);
    try {
      const authorization = `Bearer ${apiKey.trim()}`;
      const response = await fetch(modelCatalogUrl(endpoint.url), { headers: { Authorization: authorization }, signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error('Unable to verify API key');
      const models = readEndpointModels(await response.json(), 'chat');
      await saveCustomChatEndpoint({ ...createCustomEndpointState(), endpointUrl: endpoint.url, providerName: endpoint.name,
        headers: [{ id: 'api-key', name: 'Authorization', value: authorization, isSecret: true }], models,
        selectedModelId: models.find(value => value.id === model)?.id ?? models[0]?.id ?? '', isConnected: models.length > 0, catalogVerified: true }, true, assertCurrent);
      setApiKey(''); setSaved(true); onSaved?.();
    } catch {
      if (scopeChanged()) setApiKey('');
      setError(scopeChanged() ? scopeMessage : 'Couldn’t save this API key. Check it and try again.');
    }
    finally { setSaving(false); }
  };
  return <div className="space-y-3">
    <div className="text-sm font-medium">Add API key</div>
      <label className="block space-y-2 text-sm">API key provider
        <select aria-label="API key provider" value={apiProvider} disabled={saving}
          onChange={event => { setApiProvider(event.target.value as 'codex' | 'grok'); setApiKey(''); setError(null); setSaved(false); }}
          className="block w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-neutral-950">
          <option value="codex">OpenAI</option><option value="grok">Grok</option>
        </select>
      </label>
      <p className="text-xs text-neutral-500">Save once on this computer, then select the key through your model proxy on authorized devices.</p>
      <label className="block space-y-2 text-sm">API key
        <input type="password" autoComplete="off" spellCheck={false} value={apiKey} disabled={disabled || saving}
          onChange={event => { setApiKey(event.target.value); setSaved(false); setError(null); }}
          className={`block w-full rounded-lg border px-3 py-2 ${appearance === 'light' ? 'border-neutral-200 bg-white text-neutral-950' : 'border-slate-600 bg-slate-900 text-slate-100'}`} />
      </label>
      <button type="button" disabled={disabled || saving || !apiKey.trim()} onClick={() => void save()}
        className="rounded-lg border border-neutral-400 px-3 py-2 text-sm disabled:opacity-40">{saving ? 'Saving…' : 'Save API key'}</button>
      {onCancel && <button type="button" disabled={saving} onClick={onCancel} className="ml-3 text-sm underline disabled:opacity-40">Cancel</button>}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      {saved && <p role="status" className="text-xs text-emerald-600">API key saved.</p>}
  </div>;
}
