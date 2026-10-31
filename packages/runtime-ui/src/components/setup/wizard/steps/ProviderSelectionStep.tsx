import { useTypedTranslation } from '@/i18n';
import { getAssetPath } from '@/utils/assets';

import type { Provider } from '@aglit-ai/types';
import { getProviderLogoFile } from '@aglit-ai/types';

import {
  ProviderSelectorChips,
  type ProviderSelectorOption,
} from '../../../chat/shared/ProviderSelectorChips';
import { SetupStepCard, SetupStepLayout } from '../SetupStepPrimitives';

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

  return (
    <SetupStepLayout
      title={t('setupWizard.steps.providerSelection.title')}
      subtitle={t('setupWizard.steps.providerSelection.subtitle')}
    >
      <SetupStepCard>
        <ProviderSelectorChips
          label={t('setupWizard.steps.providerSelection.providerLabel')}
          options={providerOptions.map(option => ({
            ...option,
            iconSrc: getAssetPath(getProviderLogoFile(option.value)),
          }))}
          value={selectedProvider}
          onChange={onSelectProvider}
        />
      </SetupStepCard>
    </SetupStepLayout>
  );
}
