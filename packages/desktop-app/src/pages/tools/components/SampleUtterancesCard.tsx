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
      description="Exact phrases that instantly trigger this tool in chat."
    >
      <StringListEditor
        values={values}
        onChange={onChange}
        placeholder="e.g. Start local dev"
        addPlaceholder="Add a phrase"
        addButtonLabel="Add phrase"
        helpText="Matches are case-insensitive and require an exact phrase match."
        disabled={disabled}
        variant="preview"
      />
    </DetailSectionCard>
  );
}
