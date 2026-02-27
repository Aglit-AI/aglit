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
  return (
    <DetailSectionCard
      title="Sample Utterances"
      description="Example phrases that improve this tool's recommendation relevance."
    >
      <StringListEditor
        values={values}
        onChange={onChange}
        placeholder="e.g. Start local dev"
        addPlaceholder="Add a phrase"
        addButtonLabel="Add phrase"
        helpText="Phrases are matched case-insensitively and used as relevance hints."
        disabled={disabled}
        variant="preview"
      />
    </DetailSectionCard>
  );
}
