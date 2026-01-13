'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.normalizeIntroPhraseText =
  exports.buildIntroPhraseAssetPath =
  exports.buildIntroPhraseAssetRelativePath =
  exports.buildIntroPhraseFilename =
  exports.INTRO_PHRASE_ASSET_SUBDIR =
  exports.INTRO_PHRASE_SESSION_ID =
    void 0;
exports.INTRO_PHRASE_SESSION_ID = 'intro-phrases';
exports.INTRO_PHRASE_ASSET_SUBDIR = 'artifacts/intro-phrases';
const normalizeIntroPhrase = phrase => phrase.trim();
const fnv1aHash = value => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = (hash + (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};
/**
 * Build cache filename for intro phrase.
 * Includes voice ID and speed in hash so different settings have different cache files.
 * @param phrase - The text to synthesize
 * @param voiceId - Optional voice ID (e.g., 'af_sky')
 * @param speed - Optional speed multiplier (e.g., 1.5)
 */
const buildIntroPhraseFilename = (phrase, voiceId, speed) => {
  const normalized = normalizeIntroPhrase(phrase);
  // Include voice ID and speed in hash so cache is invalidated when settings change
  // Round speed to 2 decimal places to avoid floating point issues
  const speedStr = speed !== undefined ? speed.toFixed(2) : '';
  const hashInput = [normalized, voiceId || '', speedStr].filter(Boolean).join('::');
  const hash = fnv1aHash(hashInput);
  return `intro-${hash}.wav`;
};
exports.buildIntroPhraseFilename = buildIntroPhraseFilename;
const buildIntroPhraseAssetRelativePath = (phrase, voiceId, speed) => {
  return `${exports.INTRO_PHRASE_ASSET_SUBDIR}/${(0, exports.buildIntroPhraseFilename)(phrase, voiceId, speed)}`;
};
exports.buildIntroPhraseAssetRelativePath = buildIntroPhraseAssetRelativePath;
const buildIntroPhraseAssetPath = (agentId, phrase, voiceId, speed) => {
  const encodedAgent = encodeURIComponent(agentId);
  return `/session-assets/${encodedAgent}/${exports.INTRO_PHRASE_SESSION_ID}/${(0, exports.buildIntroPhraseAssetRelativePath)(phrase, voiceId, speed)}`;
};
exports.buildIntroPhraseAssetPath = buildIntroPhraseAssetPath;
const normalizeIntroPhraseText = phrase => normalizeIntroPhrase(phrase);
exports.normalizeIntroPhraseText = normalizeIntroPhraseText;
