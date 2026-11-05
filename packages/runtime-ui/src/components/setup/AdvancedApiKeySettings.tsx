import { useState } from 'react';
import type { Provider } from '@aglit-ai/types';
import { ChevronDown } from 'lucide-react';
import { CustomEndpointConfig, createCustomEndpointState, type CustomEndpointState } from './CustomEndpointConfig';
import { saveCustomChatEndpoint } from './save-custom-chat-endpoint';

const apiProviders = { openai: { name: 'OpenAI', endpoint: 'https://api.openai.com/v1' }, grok: { name: 'Grok (xAI)', endpoint: 'https://api.x.ai/v1' }, custom: { name: 'Other OpenAI-compatible provider', endpoint: '' } };

export function AdvancedApiKeySettings({ disabled = false, appearance = 'dark', provider, onSaved }: {
  disabled?: boolean; appearance?: 'light' | 'dark'; provider?: Provider | null; onSaved(): void;
}) {
  const [open, setOpen] = useState(false);
  const [apiProvider, setApiProvider] = useState<keyof typeof apiProviders>(provider === 'grok' ? 'grok' : 'openai');
  const preset = apiProviders[apiProvider];
  const emptyConfig = (): CustomEndpointState => ({ ...createCustomEndpointState(), endpointUrl: preset.endpoint, providerName: preset.name });
  const [config, setConfig] = useState(emptyConfig);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async () => {
    setSaving(true); setError(null); setSaved(false);
    try {
      await saveCustomChatEndpoint(config);
      setConfig(emptyConfig());
      setSaved(true);
      onSaved();
    } catch {
      setError('Couldn’t save this connection. Check the endpoint and try again.');
    } finally { setSaving(false); }
  };
  return <div className="border-t border-neutral-500/20 pt-3">
    <button type="button" aria-expanded={open} disabled={disabled || saving}
      className="flex w-full items-center justify-between gap-3 py-1 text-left text-sm disabled:opacity-50"
      onClick={() => setOpen(value => !value)}>
      <span>Advanced <span className="text-neutral-500">· Use an API key</span></span>
      <ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
    {open && <fieldset disabled={disabled || saving} className="mt-4 min-w-0 space-y-4">
      <label className="block space-y-2 text-sm font-medium">API provider
        <select value={apiProvider} className="block w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-neutral-950"
          onChange={event => { const value = event.target.value as keyof typeof apiProviders; setApiProvider(value);
            setConfig({ ...createCustomEndpointState(), endpointUrl: apiProviders[value].endpoint, providerName: apiProviders[value].name }); setSaved(false); setError(null); }}>
          {Object.entries(apiProviders).map(([id, value]) => <option key={id} value={id}>{value.name}</option>)}
        </select>
      </label>
      <div className={`${appearance === 'light' ? '[&_.text-white]:text-neutral-950 [&_.text-slate-300]:text-neutral-700 [&_.text-slate-400]:text-neutral-500 [&_.bg-slate-800]:bg-white [&_.bg-slate-800/50]:bg-neutral-50 [&_.bg-slate-900/50]:bg-neutral-50 [&_.border-slate-700]:border-neutral-200 [&_button]:!bg-neutral-100 [&_button]:!text-neutral-950' : ''}`}>
        <CustomEndpointConfig capability="chat" state={config} apiKeyInput defaultEndpoint={preset.endpoint || undefined} onChange={value => { setConfig(value); setSaved(false); setError(null); }} />
      </div>
      <p className="text-xs text-neutral-500">This connection is saved on the selected computer and appears in its account and model choices.</p>
      <button type="button" disabled={disabled || saving || !config.isConnected || !config.selectedModelId}
        className="rounded-lg bg-neutral-950 px-4 py-2 text-neutral-50 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40"
        onClick={() => void save()}>{saving ? 'Saving…' : 'Save API connection'}</button>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      {saved && <p role="status" className="text-xs text-emerald-600">API connection saved. Choose it from the account list above.</p>}
    </fieldset>}
  </div>;
}
