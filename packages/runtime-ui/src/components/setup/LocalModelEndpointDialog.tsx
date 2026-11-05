import { modelProxyAction } from './model-proxy-action';
import { useEffect, useState } from 'react';
import { Dialog } from '../Dialog';
import { createCustomEndpointState, modelCatalogUrl, readEndpointModels } from './custom-endpoint-config';
import { saveCustomChatEndpoint } from './save-custom-chat-endpoint';

export function LocalModelEndpointDialog({ isOpen, onClose, zIndex }: { isOpen: boolean; onClose(): void; zIndex?: number }) {
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<ReturnType<typeof readEndpointModels>>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!isOpen) return;
    setUrl(''); setModel(''); setModels([]); setName(''); setError(''); setVerified(false);
  }, [isOpen]);
  const load = async () => {
    setBusy(true); setError('');
    try {
      const catalog = await modelProxyAction({model_action:'discover',endpoint_url:url.trim()});
      const choices = catalog.models;
      if (!choices.length) throw new Error('No models found. Enter a model ID to save this endpoint.');
      setModels(choices); setModel(choices[0].id);
      setName(catalog.name || new URL(url.trim()).host); setVerified(true);
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not load models. Check the endpoint or enter a model ID.'); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setError('');
    try {
      modelCatalogUrl(url.trim());
      const id = model.trim();
      if (!id || id.length > 128) throw new Error('Enter a model ID of up to 128 characters.');
      await saveCustomChatEndpoint({ ...createCustomEndpointState(), endpointUrl: url.trim(),
        providerName: name || new URL(url.trim()).host, selectedModelId: id,
        models: models.some(value => value.id === id) ? models : [{ id, displayName: id }],
        isConnected: true, catalogVerified: verified && models.some(value => value.id === id),
      });
      onClose();
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not save endpoint. Try again.'); }
    finally { setBusy(false); }
  };
  const field = 'w-full rounded-lg border border-neutral-300 bg-white px-3 py-2.5 text-sm text-black placeholder:text-neutral-400 focus:border-black focus:outline-none focus:ring-1 focus:ring-black disabled:opacity-50';
  return <Dialog isOpen={isOpen} onClose={() => { if (!busy) onClose(); }} title="Custom endpoint"
    description="Connect a model running on this computer." showHeaderIcon={false} maxWidth="lg" zIndex={zIndex}
    className="bg-white text-black" contentClassName="bg-white text-black">
    <div className="space-y-5 p-5">
      <p className="text-sm leading-6 text-neutral-600">Your local endpoint handles provider sign-in and API keys.</p>
      <div className="space-y-2">
        <label htmlFor="custom-model-url" className="block text-sm font-medium text-black">Endpoint URL</label>
        <div className="flex gap-2">
          <input id="custom-model-url" type="url" placeholder="http://127.0.0.1:8000" autoCapitalize="none" spellCheck={false}
            value={url} disabled={busy} onChange={event => { setUrl(event.target.value); setModels([]); setModel(''); setName(''); setVerified(false); setError(''); }} className={field} />
          <button type="button" disabled={busy || !url.trim()} onClick={() => void load()}
            className="shrink-0 rounded-lg border border-neutral-300 bg-white px-3 text-sm font-medium text-black hover:bg-neutral-100 disabled:opacity-40">{busy ? 'Working…' : 'Load models'}</button>
        </div>
      </div>
      <div className="space-y-2">
        <label htmlFor="custom-model-id" className="block text-sm font-medium text-black">Model</label>
        <input id="custom-model-id" value={model} onChange={event => setModel(event.target.value)} disabled={busy}
          list="custom-endpoint-models" placeholder="Load models or enter a model ID" maxLength={128} className={field} />
        <datalist id="custom-endpoint-models">{models.map(value => <option key={value.id} value={value.id}>{value.displayName}</option>)}</datalist>
      </div>
      {error && <p role="alert" className="rounded-lg border border-neutral-300 bg-neutral-50 p-3 text-sm text-black">{error}</p>}
      <div className="flex justify-end gap-2 border-t border-neutral-200 pt-4">
        <button type="button" disabled={busy} onClick={onClose} className="rounded-lg px-4 py-2.5 text-sm font-medium text-neutral-700 hover:bg-neutral-100 disabled:opacity-40">Cancel</button>
        <button type="button" disabled={busy || !url.trim() || !model.trim()} onClick={() => void save()}
          className="rounded-lg bg-black px-4 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-30">{busy ? 'Working…' : 'Save endpoint'}</button>
      </div>
    </div>
  </Dialog>;
}
