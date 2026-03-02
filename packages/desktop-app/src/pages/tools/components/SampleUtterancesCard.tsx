import { useTypedTranslation } from '@/i18n';

import { StringListEditor } from '@aglit-ai/shared-ui';

import { DetailSectionCard } from '../../../components/DetailSectionCard';

interface SampleUtterancesCardProps {
  values: string[];
  onChange?: (values: string[]) => void;
  disabled?: boolean;
}

export function SampleUtterancesCard({
  values,
  onChange,
  disabled = false,
}: SampleUtterancesCardProps) {
  const { t } = useTypedTranslation();
  return (
    <DetailSectionCard
      title={t('toolManagement.sampleUtterances.title')}
      description={t('toolManagement.sampleUtterances.description')}
    >
      <StringListEditor
        values={values}
        onChange={onChange}
        placeholder={t('toolManagement.sampleUtterances.placeholder')}
        addPlaceholder={t('toolManagement.sampleUtterances.addPlaceholder')}
        addButtonLabel={t('toolManagement.sampleUtterances.addButtonLabel')}
        helpText={t('toolManagement.sampleUtterances.helpText')}
        disabled={disabled}
        variant="preview"
      />
    </DetailSectionCard>
  );
}
