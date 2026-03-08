export const HOME_PERSONALIZATION_SESSION_ID = 'home-personalization';
export const HOME_PERSONALIZATION_VERSION = 1;

export type HomeBackgroundMediaType = 'image' | 'video';
export type HomeThemeAccentPreset = 'blue-sky' | 'ocean-mint' | 'sunrise';
export type HomeThemeFontPreset = 'default' | 'script' | 'sans';
export type HomeThemeTintPreset = 'blue' | 'amber' | 'rose' | 'emerald';

export interface HomePersonalizationMediaAsset {
  filePath: string;
  assetUrl: string;
  prompt?: string;
  provider?: string;
}

export interface HomeBackgroundPersonalization extends HomePersonalizationMediaAsset {
  mediaType: HomeBackgroundMediaType;
  thumbnailAssetUrl?: string;
  thumbnailFilePath?: string;
  locationLabel?: string;
  originalPhotoAssetUrl?: string;
  originalPhotoFilePath?: string;
  source?: 'generated' | 'photo_edit';
}

export type HomeMusicSource = 'generated' | 'spotify' | 'mixed' | 'local';

export interface HomeMusicPersonalization {
  filePath?: string;
  assetUrl?: string;
  prompt?: string;
  provider?: string;
  title?: string;
  artist?: string;
  source?: HomeMusicSource;
  spotifyTrackUrl?: string;
  spotifyEmbedUrl?: string;
  albumArtFilePath?: string;
  albumArtAssetUrl?: string;
  albumArtUrl?: string;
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
  music?: HomeMusicPersonalization[];
  theme?: HomePersonalizationTheme;
}
