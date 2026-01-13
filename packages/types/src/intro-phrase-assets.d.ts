export declare const INTRO_PHRASE_SESSION_ID = 'intro-phrases';
export declare const INTRO_PHRASE_ASSET_SUBDIR = 'artifacts/intro-phrases';
/**
 * Build cache filename for intro phrase.
 * Includes voice ID and speed in hash so different settings have different cache files.
 * @param phrase - The text to synthesize
 * @param voiceId - Optional voice ID (e.g., 'af_sky')
 * @param speed - Optional speed multiplier (e.g., 1.5)
 */
export declare const buildIntroPhraseFilename: (
  phrase: string,
  voiceId?: string,
  speed?: number
) => string;
export declare const buildIntroPhraseAssetRelativePath: (
  phrase: string,
  voiceId?: string,
  speed?: number
) => string;
export declare const buildIntroPhraseAssetPath: (
  agentId: string,
  phrase: string,
  voiceId?: string,
  speed?: number
) => string;
export declare const normalizeIntroPhraseText: (phrase: string) => string;
