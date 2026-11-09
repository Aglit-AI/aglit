import { useEffect, useState } from 'react';

import type { Provider, ProviderModelSettings } from '@aglit-ai/types';

import { ProviderModelSelector } from '../../settings/ProviderModelSelector';

interface SessionModelsTabProps {
  employeeId: string;
  settings?: ProviderModelSettings | null;
  onChange?: (settings: ProviderModelSettings) => Promise<void>;
  disabled?: boolean;
  disabledReason?: string;
}

export function SessionModelsTab({
  employeeId,
  settings,
  onChange,
  disabled = false,
  disabledReason,
}: SessionModelsTabProps) {
  const [provider, setProvider] = useState<Provider | null>(settings?.chatProvider ?? null);
  const [connectionId, setConnectionId] = useState<string | null>(settings?.chatEndpointId || null);
  const [valid, setValid] = useState(false);
  const [model, setModel] = useState(settings?.chatModel ?? '');
  const [useModelProxy,setUseModelProxy]=useState(settings?.useModelProxy===true);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (dirty) return;
    setProvider(settings?.chatProvider ?? null);
    setModel(settings?.chatModel ?? '');
    setConnectionId(settings?.chatEndpointId || null);
    setUseModelProxy(settings?.useModelProxy===true);
  }, [dirty, settings]);

  const save = async () => {
    if (!provider || !model || !onChange) return;
    setSaving(true);
    setError(null);
    try {
      await onChange({
        ...settings,
        chatProvider: provider,
        useModelProxy,
        chatModel: model,
        chatEndpointId: connectionId ?? '',
      });
      setDirty(false);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to update models.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 rounded-xl border border-neutral-200 bg-white p-4">
      <div>
        <h3 className="text-sm font-semibold text-neutral-950">Model</h3>
        <p className="mt-1 text-[12px] text-neutral-600">
          Choose the provider and model used for new responses in this chat.
        </p>
      </div>
      <ProviderModelSelector
        appearance="light"
        employeeId={employeeId}
        provider={provider}
        model={model}
        connectionId={connectionId}
        onConnectionChange={id => { setConnectionId(id); setDirty(true); }}
        onValidityChange={setValid}
        disabled={disabled || saving}
        useModelProxy={useModelProxy}
        onModelProxyChange={enabled=>{setUseModelProxy(enabled);setDirty(true)}}
        onChange={(nextProvider, nextModel) => {
          setProvider(nextProvider);
          setModel(nextModel);
          setDirty(true);
          setError(null);
        }}
      />
      {disabled && disabledReason ? (
        <p className="text-[11px] text-neutral-500">{disabledReason}</p>
      ) : null}
      {error ? <p className="text-[11px] text-red-600">{error}</p> : null}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void save()}
          disabled={!valid || !dirty || disabled || saving || !provider || !model || !onChange}
          className="rounded-md bg-neutral-950 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-neutral-800 disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
