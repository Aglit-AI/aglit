export const HOME_PERSONALIZATION_SESSION_ID = 'home-personalization';
export const HOME_PERSONALIZATION_VERSION = 1;
export const DEFAULT_HOME_PERSONALIZATION_SCOPE_ID = 'home-default-aglit';
export const HOME_PERSONALIZATION_REFERENCE_SCOPE_PREFIX = 'home-reference-aglit-';

export const buildHomePersonalizationScopeId = (referenceId?: string | null): string => {
  const normalizedReferenceId =
    typeof referenceId === 'string' ? referenceId.trim().toLowerCase() : '';
  if (!normalizedReferenceId) {
    return DEFAULT_HOME_PERSONALIZATION_SCOPE_ID;
  }
  const safeReferenceId = normalizedReferenceId.replace(/[^a-z0-9._-]+/g, '-');
  return `${HOME_PERSONALIZATION_REFERENCE_SCOPE_PREFIX}${safeReferenceId}`;
};

export type HomeBackgroundMediaType = 'image' | 'video';
export type HomeThemeAccentPreset = 'blue-sky' | 'ocean-mint' | 'sunrise';
export type HomeThemeFontPreset = 'default' | 'script' | 'sans';
export type HomeThemeTintPreset = 'blue' | 'amber' | 'rose' | 'emerald';

export interface HomePersonalizationMediaAsset {
  filePath: string;
  assetUrl: string;
  prompt?: string;
  provider?: string;
  sourceTypes?: string[];
}

export interface HomeBackgroundPersonalization extends HomePersonalizationMediaAsset {
  mediaType: HomeBackgroundMediaType;
  thumbnailAssetUrl?: string;
  thumbnailFilePath?: string;
  imageGenProvider?: string;
  sourceTypes?: string[];
  locationLabel?: string;
  specialEventLabel?: string;
  originalPhotoAssetUrl?: string;
  originalPhotoFilePath?: string;
  originalPhotoTimestamp?: string;
  sourcePhotoFingerprint?: string;
  toolName?: string;
  source?: 'generated' | 'photo_edit';
}

export interface HomeBackgroundProcessingHistoryEntry {
  fingerprint: string;
  processedAt: string;
  mediaType: HomeBackgroundMediaType;
  imageGenProvider?: string;
  originalPhotoFilePath?: string;
  originalPhotoAssetUrl?: string;
  originalPhotoTimestamp?: string;
  sourcePhotoFingerprint?: string;
  prompt?: string;
  provider?: string;
  sourceTypes?: string[];
  toolName?: string;
  source?: 'generated' | 'photo_edit';
}

export type HomeMusicSource = 'generated' | 'spotify' | 'mixed' | 'local';

export interface HomeMusicPersonalization {
  filePath?: string;
  assetUrl?: string;
  prompt?: string;
  provider?: string;
  sourceTypes?: string[];
  title?: string;
  artist?: string;
  source?: HomeMusicSource;
  spotifyTrackUrl?: string;
  spotifyEmbedUrl?: string;
  albumArtFilePath?: string;
  albumArtAssetUrl?: string;
  albumArtUrl?: string;
  originalAudioFilePath?: string;
  originalAudioAssetUrl?: string;
}

export interface HomePersonalizationTheme {
  accentGradient?: string[];
  buttonGradient?: string[];
  surfaceTint?: string;
  borderColor?: string;
  titleColor?: string;
  subtitleColor?: string;
  composerBackground?: string;
  composerBorderColor?: string;
  titleFontFamily?: string;
  bodyFontFamily?: string;
  accentPreset?: HomeThemeAccentPreset;
  titleFont?: HomeThemeFontPreset;
  bodyFont?: HomeThemeFontPreset;
  tintPreset?: HomeThemeTintPreset;
}

export interface HomePersonalization {
  version: number;
  updatedAt: string;
  backgrounds?: HomeBackgroundPersonalization[];
  backgroundHistory?: HomeBackgroundProcessingHistoryEntry[];
  removedBackgroundFingerprints?: string[];
  music?: HomeMusicPersonalization[];
  theme?: HomePersonalizationTheme;
}
