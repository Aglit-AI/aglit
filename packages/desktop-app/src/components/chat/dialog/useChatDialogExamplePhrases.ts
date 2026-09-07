import { useMemo } from 'react';
import {
  examplePhrasesToStrings,
  filterExamplePhrasesByTags,
  normalizeExamplePhraseList,
} from '@aglit-ai/types';

type UseChatDialogExamplePhrasesParams = {
  examplePhraseTagFilter?: string | string[] | null;
  resolvedAgent: { examplePhrases?: Parameters<typeof normalizeExamplePhraseList>[0] } | null | undefined;
};

// Suggestions come from already-loaded agent metadata. Opening a chat must not
// launch background tool calls or proactive generation requests.
export const useChatDialogExamplePhrases = ({
  resolvedAgent,
  examplePhraseTagFilter,
}: UseChatDialogExamplePhrasesParams) => {
  const examplePhrases = useMemo(() => {
    const phrases = normalizeExamplePhraseList(resolvedAgent?.examplePhrases).filter(
      entry => !entry.tags?.some(tag => tag.trim().toLowerCase() === 'proactive')
    );
    const filtered = examplePhraseTagFilter
      ? filterExamplePhrasesByTags(phrases, examplePhraseTagFilter)
      : phrases;
    return examplePhrasesToStrings(filtered.length ? filtered : phrases);
  }, [resolvedAgent?.examplePhrases, examplePhraseTagFilter]);
  return { examplePhrases };
};
