import { useMemo } from 'react';

import { useIntervalRotation } from './useIntervalRotation';

const EXAMPLE_PHRASE_ROTATION_INTERVAL_MS = 9000;
const MAX_PLACEHOLDER_EXAMPLE_PHRASE_CHARS = 72;
const truncatePhrase = (phrase, maxChars) => {
  const normalized = phrase.trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
};
const buildTryPhraseLabel = (prefix, phrase, maxPhraseChars) =>
  `${prefix} "${truncatePhrase(phrase, maxPhraseChars).replace(/"/g, "'")}"`;
export function useChatLandingComposerPlaceholder(props) {
  const { phrases, selectedAgentName } = props;
  const rotatingPhrase = useIntervalRotation(phrases, EXAMPLE_PHRASE_ROTATION_INTERVAL_MS);
  return useMemo(() => {
    if (rotatingPhrase) {
      return buildTryPhraseLabel(
        'Try asking',
        rotatingPhrase,
        MAX_PLACEHOLDER_EXAMPLE_PHRASE_CHARS
      );
    }
    return `Message ${selectedAgentName}`;
  }, [rotatingPhrase, selectedAgentName]);
}
