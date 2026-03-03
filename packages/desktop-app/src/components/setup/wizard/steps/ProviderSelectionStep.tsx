import { type TranslationKey, useTypedTranslation } from '@/i18n';
import { getAssetPath } from '@/utils/assets';

import type { Provider } from '@aglit-ai/types';
import { getProviderLogoFile } from '@aglit-ai/types';

import {
  ProviderSelectorChips,
  type ProviderSelectorOption,
} from '../../../chat/shared/ProviderSelectorChips';

const PROVIDER_DESCRIPTION_KEYS: Partial<Record<Provider, TranslationKey>> = {
  gemini: 'setupWizard.steps.providerSelection.providerDescriptions.gemini',
  claude: 'setupWizard.steps.providerSelection.providerDescriptions.claude',
  codex: 'setupWizard.steps.providerSelection.providerDescriptions.codex',
  qwen: 'setupWizard.steps.providerSelection.providerDescriptions.qwen',
  ollama: 'setupWizard.steps.providerSelection.providerDescriptions.ollama',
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
  const { t } = useTypedTranslation();
  const selectedDescriptionKey = PROVIDER_DESCRIPTION_KEYS[selectedProvider];
  const selectedDescription = selectedDescriptionKey
    ? t(selectedDescriptionKey)
    : t('setupWizard.steps.providerSelection.providerDescriptions.default');

  return (
    <div className="flex flex-col gap-4 text-sm text-slate-200">
      <div>
        <p className="text-lg font-semibold text-slate-100">
          {t('setupWizard.steps.providerSelection.title')}
        </p>
        <p className="mt-1 text-slate-300">{t('setupWizard.steps.providerSelection.subtitle')}</p>
      </div>

      <ProviderSelectorChips
        label={t('setupWizard.steps.providerSelection.providerLabel')}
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
        {t('setupWizard.steps.providerSelection.apiKeySupportNote')}
      </div>
    </div>
  );
}
