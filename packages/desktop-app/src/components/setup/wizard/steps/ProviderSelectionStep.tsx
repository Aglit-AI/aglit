import { getAssetPath } from '@/utils/assets';

import type { Provider } from '@aglit-ai/types';
import { getProviderLogoFile } from '@aglit-ai/types';

import {
  ProviderSelectorChips,
  type ProviderSelectorOption,
} from '../../../chat/shared/ProviderSelectorChips';

const PROVIDER_DESCRIPTIONS: Partial<Record<Provider, string>> = {
  gemini: 'Free to start. Upgrading can unlock higher quotas.',
  claude: 'Requires a paid subscription.',
  codex: 'Requires a paid subscription.',
  qwen: 'Free to use.',
  ollama: 'Runs locally on your machine.',
};

type ProviderSelectionStepProps = {
  selectedProvider: Provider;
  providerOptions: ProviderSelectorOption[];
  onSelectProvider: (provider: Provider) => void;
};

export function ProviderSelectionStep({
  selectedProvider,
  providerOptions,
  onSelectProvider,
}: ProviderSelectionStepProps) {
  const selectedDescription =
    PROVIDER_DESCRIPTIONS[selectedProvider] ?? 'Configure this provider in settings.';

  return (
    <div className="flex flex-col gap-4 text-sm text-slate-200">
      <div>
        <p className="text-lg font-semibold text-slate-100">Select your LLM provider</p>
        <p className="mt-1 text-slate-300">
          Choose the provider you want to use for chat. You can change this any time in Settings and
          per session.
        </p>
      </div>

      <ProviderSelectorChips
        label="Provider"
        options={providerOptions.map(option => ({
          ...option,
          iconSrc: getAssetPath(getProviderLogoFile(option.value)),
        }))}
        value={selectedProvider}
        onChange={onSelectProvider}
      />

      <div className="rounded-lg border border-cyan-400/55 bg-cyan-500/12 px-3 py-2 text-xs text-cyan-50">
        {selectedDescription}
      </div>

      <div className="rounded-lg border border-sky-500/35 bg-sky-500/10 px-3 py-2 text-xs text-sky-100">
        Gemini, Claude, Codex, and Qwen also support API keys. Configure API keys in the Settings
        dialog after initial setup.
      </div>
    </div>
  );
}
