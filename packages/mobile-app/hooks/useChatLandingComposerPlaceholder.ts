import { useMemo } from 'react';

import { DEFAULT_CHAT_LANDING_AGLIT_ID, ROOT_AGENT_NAME } from '../config/mobileAppConstants';
import { useIntervalRotation } from './useIntervalRotation';

const EXAMPLE_PHRASE_ROTATION_INTERVAL_MS = 9000;
const MAX_PLACEHOLDER_EXAMPLE_PHRASE_CHARS = 72;

const truncatePhrase = (phrase: string, maxChars: number): string => {
  const normalized = phrase.trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
};

const buildTryPhraseLabel = (
  prefix: 'Try asking' | 'Try saying',
  phrase: string,
  maxPhraseChars: number
): string => `${prefix} "${truncatePhrase(phrase, maxPhraseChars).replace(/"/g, "'")}"`;

type UseChatLandingComposerPlaceholderProps = {
  phrases: string[];
  fallbackPhrases?: string[];
  selectedAgentName: string;
};

export function useChatLandingComposerPlaceholder(props: UseChatLandingComposerPlaceholderProps) {
  const { phrases, fallbackPhrases = [], selectedAgentName } = props;
  const rotatingPhrase = useIntervalRotation(phrases, EXAMPLE_PHRASE_ROTATION_INTERVAL_MS);

  return useMemo(() => {
    if (rotatingPhrase) {
      return buildTryPhraseLabel(
        'Try asking',
        rotatingPhrase,
        MAX_PLACEHOLDER_EXAMPLE_PHRASE_CHARS
      );
    }
    const firstFallbackPhrase = fallbackPhrases.find(
      phrase => typeof phrase === 'string' && phrase.trim().length > 0
    );
    if (firstFallbackPhrase) {
      return buildTryPhraseLabel(
        'Try asking',
        firstFallbackPhrase,
        MAX_PLACEHOLDER_EXAMPLE_PHRASE_CHARS
      );
    }
    const normalizedSelectedAgentName = selectedAgentName.trim();
    const displayAgentName =
      normalizedSelectedAgentName.length > 0 &&
      normalizedSelectedAgentName !== DEFAULT_CHAT_LANDING_AGLIT_ID &&
      normalizedSelectedAgentName !== 'default'
        ? normalizedSelectedAgentName
        : ROOT_AGENT_NAME;
    return `Message ${displayAgentName}`;
  }, [fallbackPhrases, rotatingPhrase, selectedAgentName]);
}
