import { useMemo } from 'react';

import type { Provider } from '@aglit-ai/types';
import {
  PROVIDER_MODELS,
  getProviderLogoFile,
  getProviderModels,
  providerDisplayLabel,
} from '@aglit-ai/types';

import { getAssetPath } from '../../utils/assets';
import { getDefaultModelForProvider } from '../../utils/providerSettings';
import { GlassSelectMenu } from '../shared/GlassSelectMenu';

interface ProviderModelSelectorProps {
  provider: Provider | null;
  model: string;
  onChange: (provider: Provider, model: string) => void;
  disabled?: boolean;
}

export function ProviderModelSelector({
  provider,
  model,
  onChange,
  disabled = false,
}: ProviderModelSelectorProps) {
  const providerOptions = useMemo(
    () =>
      (Object.keys(PROVIDER_MODELS) as Provider[]).map(value => ({
        value,
        label: providerDisplayLabel(value),
        icon: (
          <span className="flex h-5 w-5 items-center justify-center rounded-md bg-white/90 p-0.5">
            <img src={getAssetPath(getProviderLogoFile(value))} alt="" className="h-full w-full" />
          </span>
        ),
      })),
    []
  );
  const modelOptions = useMemo(
    () => getProviderModels(provider).map(value => ({ value: value.id, label: value.id })),
    [provider]
  );

  const changeProvider = (nextProvider: Provider) => {
    const availableModels = getProviderModels(nextProvider).map(value => value.id);
    const nextModel = availableModels.includes(model)
      ? model
      : (getDefaultModelForProvider(nextProvider) ?? availableModels[0] ?? '');
    onChange(nextProvider, nextModel);
  };

  return (
    <div className="space-y-4">
      <label className="block space-y-1.5">
        <span className="text-[12px] font-medium text-slate-300">Provider</span>
        <GlassSelectMenu
          value={provider}
          options={providerOptions}
          onChange={changeProvider}
          disabled={disabled}
          ariaLabel="AI provider"
          placeholder="Select a provider"
          buttonClassName="w-full text-[12px]"
        />
      </label>
      <label className="block space-y-1.5">
        <span className="text-[12px] font-medium text-slate-300">Model</span>
        <GlassSelectMenu
          value={model || null}
          options={modelOptions}
          onChange={nextModel => provider && onChange(provider, nextModel)}
          disabled={disabled || !provider || modelOptions.length === 0}
          ariaLabel="AI model"
          placeholder={provider ? 'Select a model' : 'Select a provider first'}
          buttonClassName="w-full text-[12px]"
        />
      </label>
    </div>
  );
}
