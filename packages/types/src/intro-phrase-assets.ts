export const INTRO_PHRASE_SESSION_ID = 'intro-phrases';
export const INTRO_PHRASE_ASSET_SUBDIR = 'artifacts/intro-phrases';

const normalizeIntroPhrase = (phrase: string): string => phrase.trim();

const fnv1aHash = (value: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = (hash + (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

/**
 * Build cache filename for intro phrase.
 * Includes voice ID in hash so different voices have different cache files.
 */
export const buildIntroPhraseFilename = (phrase: string, voiceId?: string): string => {
  const normalized = normalizeIntroPhrase(phrase);
  // Include voice ID in hash so cache is invalidated when voice changes
  const hashInput = voiceId ? `${normalized}::${voiceId}` : normalized;
  const hash = fnv1aHash(hashInput);
  return `intro-${hash}.wav`;
};

export const buildIntroPhraseAssetRelativePath = (phrase: string, voiceId?: string): string => {
  return `${INTRO_PHRASE_ASSET_SUBDIR}/${buildIntroPhraseFilename(phrase, voiceId)}`;
};

export const buildIntroPhraseAssetPath = (agentId: string, phrase: string, voiceId?: string): string => {
  const encodedAgent = encodeURIComponent(agentId);
  return `/session-assets/${encodedAgent}/${INTRO_PHRASE_SESSION_ID}/${buildIntroPhraseAssetRelativePath(
    phrase,
    voiceId
  )}`;
};

export const normalizeIntroPhraseText = (phrase: string): string => normalizeIntroPhrase(phrase);
