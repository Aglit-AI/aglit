import { useMemo } from 'react';
import { examplePhrasesToStrings, normalizeExamplePhraseList } from '@aglit-ai/types';

type UseChatDialogExamplePhrasesParams = {
  resolvedAgent: { examplePhrases?: Parameters<typeof normalizeExamplePhraseList>[0] } | null | undefined;
};

// Suggestions come only from loaded agent metadata. Tags never select or suppress phrases.
export const useChatDialogExamplePhrases = ({ resolvedAgent }: UseChatDialogExamplePhrasesParams) => {
  const examplePhrases = useMemo(
    () => examplePhrasesToStrings(normalizeExamplePhraseList(resolvedAgent?.examplePhrases)),
    [resolvedAgent?.examplePhrases]
  );
  return { examplePhrases };
};
