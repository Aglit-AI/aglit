import { useEffect, useMemo, useState } from 'react';

import type { RegisteredEndpoint, Provider } from '@aglit-ai/types';
import {
  RuntimeApiEndpoint,
  PROVIDER_MODELS,
  getProviderLogoFile,
  getProviderModels,
  providerDisplayLabel,
} from '@aglit-ai/types';

import { getAssetPath } from '../../utils/assets';
import { getDefaultModelForProvider } from '../../utils/providerSettings';
import { GlassSelectMenu } from '../shared/GlassSelectMenu';
import { getRuntimeAPI } from '../../api/runtime-api';
import { CustomerSetupModelSelect, CustomerSetupProviderButton, customerProviderLabels } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';
import type { CustomerLocalProvider } from '../../../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';

type AccountCatalog = { models: { id: string; name: string; provider: string }[]; defaultModel: string | null };

interface ProviderModelSelectorProps {
  agentId: string;
  provider: Provider | null;
  model: string;
  onChange: (provider: Provider, model: string) => void;
  disabled?: boolean;
  appearance?: 'light' | 'dark';
  onValidityChange?: (valid: boolean) => void;
}

export function ProviderModelSelector({
  agentId,
  provider,
  model,
  onChange,
  disabled = false,
  appearance = 'dark',
  onValidityChange,
}: ProviderModelSelectorProps) {
  const deviceId = useRemoteScopeStore(state => state.deviceId);
  const authEpoch = useRemoteScopeStore(state => state.cacheEpoch);
  const [attempt, setAttempt] = useState(0);
  const scope = JSON.stringify([agentId, deviceId, authEpoch, attempt]);
  const [result, setResult] = useState<{ scope: string; catalog: AccountCatalog | null; managedEndpoint?: RegisteredEndpoint } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const loaded = result?.scope === scope;
  const managedEndpoint = loaded ? result?.managedEndpoint : undefined;
  const catalog = result?.scope === scope ? result.catalog : undefined;
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    setFailure(null);
    void getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_MODEL_CATALOG, {
      input: { agentId }, cache: 'no-store', transport: 'http', signal: controller.signal,
    }).then(async value => {
      if (!value || value.success !== true || !Object.prototype.hasOwnProperty.call(value, 'catalog') ||
          (value.catalog !== null && (!Array.isArray(value.catalog?.models) || value.catalog.models.length > 512 ||
            value.catalog.models.some(model => !model || typeof model.id !== 'string' || typeof model.name !== 'string') ||
            (value.catalog.defaultModel !== null && !value.catalog.models.some(model => model.id === value.catalog!.defaultModel)))))
        throw new Error('Model catalog unavailable');
      const presets = value.catalog ? [] : (await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_MANAGED_MODEL_ENDPOINTS, { input: {}, transport: 'http', signal: controller.signal })).endpoints;
      if (!cancelled) setResult({ scope, catalog: value.catalog, managedEndpoint: presets[0]?.endpoint });
    }).catch(() => { if (!cancelled) setFailure(scope); })
      .finally(() => clearTimeout(timeout));
    return () => { cancelled = true; clearTimeout(timeout); controller.abort(); };
  }, [agentId, scope]);
  useEffect(() => {
    if (loaded && catalog && provider === 'codex' && model && !catalog.models.some(value => value.id === model))
      onChange('codex', catalog.defaultModel ?? '');
  }, [loaded, catalog, provider, model, onChange]);
  useEffect(() => {
    if (loaded && managedEndpoint && provider === 'aglit' && model) {
      const models = managedEndpoint.models?.chat ?? [];
      if (!models.some(value => value.id === model)) onChange('aglit', models[0]?.id ?? '');
    }
  }, [loaded, managedEndpoint, provider, model, onChange]);
  const providerOptions = useMemo(
    () => !loaded ? [] : catalog ? [{ value: 'codex' as Provider, label: ({ codex: 'ChatGPT / Codex',
      claude: 'Claude', grok: 'Grok', muse: 'Muse', antigravity: 'Antigravity' } as Record<string, string>)[catalog.models[0]?.provider ?? ''] ?? 'Connected account' }] :
      (Object.keys(PROVIDER_MODELS) as Provider[]).filter(value => value !== 'gemini').map(value => ({
        value,
        label: value === 'aglit' && managedEndpoint ? managedEndpoint.name : providerDisplayLabel(value),
        icon: (
          <span className="flex h-5 w-5 items-center justify-center rounded-md bg-white/90 p-0.5">
            <img src={getAssetPath(getProviderLogoFile(value))} alt="" className="h-full w-full" />
          </span>
        ),
      })),
    [catalog, loaded, managedEndpoint]
  );
  const modelOptions = useMemo(
    () => !loaded ? [] : catalog ? provider === 'codex' ? catalog.models.map(value => ({ value: value.id, label: value.name })) : []
      : (provider === 'aglit' && managedEndpoint ? managedEndpoint.models?.chat ?? [] : getProviderModels(provider)).map(value => ({ value: value.id, label: value.id })),
    [provider, catalog, loaded, managedEndpoint]
  );

  const selectionValid = Boolean(loaded && failure !== scope && providerOptions.some(value => value.value === provider) && modelOptions.some(value => value.value === model));
  useEffect(() => { onValidityChange?.(selectionValid); }, [onValidityChange, selectionValid]);

  const changeProvider = (nextProvider: Provider) => {
    const availableModels = catalog ? catalog.models.map(value => value.id) : (nextProvider === 'aglit' && managedEndpoint ? managedEndpoint.models?.chat ?? [] : getProviderModels(nextProvider)).map(value => value.id);
    const nextModel = availableModels.includes(model)
      ? model
      : catalog ? catalog.defaultModel ?? '' : availableModels.includes(getDefaultModelForProvider(nextProvider) ?? '') ? getDefaultModelForProvider(nextProvider)! : availableModels[0] ?? '';
    onChange(nextProvider, nextModel);
  };

  return (
    <div className="space-y-4">
      {appearance === 'light' && catalog && catalog.models[0]?.provider in customerProviderLabels ? (
        <div role="radiogroup" aria-label="AI provider" className="grid grid-cols-2 gap-3 pt-3 sm:grid-cols-3">
          <CustomerSetupProviderButton id={catalog.models[0].provider as CustomerLocalProvider}
            label={customerProviderLabels[catalog.models[0].provider as CustomerLocalProvider]}
            connected selected={provider === 'codex'} unsupported={false} accountSetupRequired={false}
            disabled={disabled} onSelect={() => changeProvider('codex')} />
        </div>
      ) : <label className="block space-y-1.5">
        <span className={`text-[12px] font-medium ${appearance === 'light' ? 'text-neutral-600' : 'text-slate-300'}`}>Provider</span>
        <GlassSelectMenu
          value={provider}
          options={providerOptions}
          onChange={changeProvider}
          disabled={disabled || !loaded}
          ariaLabel="AI provider"
          placeholder="Select a provider"
          buttonClassName={`w-full text-[12px] ${appearance === 'light' ? '!border-neutral-200 !bg-none !bg-white !text-neutral-950' : ''}`}
        />
      </label>}
      {appearance === 'light' ? <CustomerSetupModelSelect value={model}
        disabled={disabled || !loaded || !provider || modelOptions.length === 0}
        onChange={nextModel => provider && modelOptions.some(value => value.value === nextModel) && onChange(provider, nextModel)}>
        <option value="" disabled>Select a model</option>
        {modelOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </CustomerSetupModelSelect> : <label className="block space-y-1.5">
        <span className="text-[12px] font-medium text-slate-300">Model</span>
        <GlassSelectMenu
          value={model || null}
          options={modelOptions}
          onChange={nextModel => provider && modelOptions.some(value => value.value === nextModel) && onChange(provider, nextModel)}
          disabled={disabled || !provider || modelOptions.length === 0}
          ariaLabel="AI model"
          placeholder={provider ? 'Select a model' : 'Select a provider first'}
          buttonClassName="w-full text-[12px]"
        />
      </label>}
      {!loaded && failure !== scope && <p role="status" className="text-[12px] text-slate-400">Checking available models…</p>}
      {failure === scope && <div role="alert" className="text-[12px] text-slate-400">
        Couldn’t check available models. Check your model connection in host settings. <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Try again</button>
      </div>}
      {loaded && catalog?.models.length === 0 && <p role="status" className="text-[12px] text-slate-400">No models are available. Reconnect your model account in host settings.</p>}
      {loaded && catalog && <button type="button" disabled={disabled} className={`text-[12px] underline ${appearance === 'light' ? 'text-neutral-600' : 'text-slate-300'}`} onClick={() => setAttempt(value => value + 1)}>Refresh models</button>}
    </div>
  );
}
