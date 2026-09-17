import type { ImageSourcePropType, StyleProp, TextStyle, ViewStyle } from 'react-native';
import { Image, StyleSheet, Text, View } from 'react-native';

export type HomeBackgroundPersonalization = {
  filePath?: string;
  assetUrl?: string;
  prompt?: string;
  provider?: string;
  sourceTypes?: string[];
  mediaType?: string;
  thumbnailAssetUrl?: string;
  thumbnailFilePath?: string;
  imageGenProvider?: string;
  locationLabel?: string;
  originalPhotoAssetUrl?: string;
  originalPhotoFilePath?: string;
  source?: string;
};

export type HomeMusicPersonalization = {
  filePath?: string;
  assetUrl?: string;
  prompt?: string;
  provider?: string;
  sourceTypes?: string[];
  title?: string;
  artist?: string;
  source?: string;
  spotifyTrackUrl?: string;
  albumArtFilePath?: string;
  albumArtAssetUrl?: string;
  albumArtUrl?: string;
  originalAudioFilePath?: string;
  originalAudioAssetUrl?: string;
};

export type HomePersonalization = {
  version?: number;
  updatedAt?: string;
  backgrounds?: HomeBackgroundPersonalization[];
  music?: HomeMusicPersonalization[];
  theme?: Record<string, unknown>;
};

export type MobileHomePersonalizationSourceDescriptor = {
  id: string;
  label: string;
  iconSource?: ImageSourcePropType;
  needsSolidIconBackground?: boolean;
};

const SOURCE_ICON_MAP: Record<string, ImageSourcePropType | undefined> = {
  chatgpt: require('../../assets/chat-gpt.png'),
  gemini: require('../../assets/google.png'),
  grok: require('../../assets/grok.png'),
  claude: require('../../assets/anthropic.png'),
  qwen: require('../../assets/qwen.png'),
  copilot: require('../../assets/copilot.png'),
  suno: require('../../assets/suno.png'),
  spotify: require('../../assets/spotify.png'),
};

const normalizeText = (value?: string | null): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized || undefined;
};

const normalizeSourceTypes = (
  values: readonly (string | null | undefined)[] | null | undefined
): string[] | undefined => {
  if (!Array.isArray(values)) {
    return undefined;
  }
  const nextValues: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const nextValue = normalizeText(value);
    if (!nextValue) {
      continue;
    }
    const nextKey = nextValue.toLowerCase();
    if (seen.has(nextKey)) {
      continue;
    }
    seen.add(nextKey);
    nextValues.push(nextValue);
  }
  return nextValues.length > 0 ? nextValues : undefined;
};

const mergeSourceTypes = (
  ...candidates: Array<readonly (string | null | undefined)[] | string | null | undefined>
): string[] | undefined => {
  const flattened: Array<string | null | undefined> = [];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      flattened.push(...candidate);
      continue;
    }
    flattened.push(candidate as string | null | undefined);
  }
  return normalizeSourceTypes(flattened);
};

const toTitleCase = (value: string): string =>
  value
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map(token => token.slice(0, 1).toUpperCase() + token.slice(1))
    .join(' ');

const resolveSourceDescriptor = (
  value?: string | null
): MobileHomePersonalizationSourceDescriptor | null => {
  const normalized = normalizeText(value)?.toLowerCase();
  if (!normalized) {
    return null;
  }
  if (
    normalized.includes('chatgpt') ||
    normalized.includes('custom_web_chatgpt') ||
    normalized === 'openai' ||
    normalized === 'codex' ||
    normalized.startsWith('gpt')
  ) {
    return { id: 'chatgpt', label: 'ChatGPT', iconSource: SOURCE_ICON_MAP.chatgpt };
  }
  if (normalized.includes('gemini') || normalized === 'google') {
    return { id: 'gemini', label: 'Gemini', iconSource: SOURCE_ICON_MAP.gemini };
  }
  if (
    normalized.includes('grok') ||
    normalized.includes('custom_web_grok') ||
    normalized === 'xai' ||
    normalized === 'x.ai'
  ) {
    return {
      id: 'grok',
      label: 'Grok',
      iconSource: SOURCE_ICON_MAP.grok,
      needsSolidIconBackground: true,
    };
  }
  if (normalized.includes('claude') || normalized === 'anthropic') {
    return { id: 'claude', label: 'Claude', iconSource: SOURCE_ICON_MAP.claude };
  }
  if (
    normalized.includes('copilot') ||
    normalized === 'github' ||
    normalized === 'github copilot'
  ) {
    return { id: 'copilot', label: 'GitHub Copilot', iconSource: SOURCE_ICON_MAP.copilot };
  }
  if (normalized.includes('qwen') || normalized === 'tongyi') {
    return { id: 'qwen', label: 'Qwen', iconSource: SOURCE_ICON_MAP.qwen };
  }
  if (normalized.includes('suno') || normalized.includes('custom_web_suno')) {
    return { id: 'suno', label: 'Suno', iconSource: SOURCE_ICON_MAP.suno };
  }
  if (normalized.includes('spotify')) {
    return { id: 'spotify', label: 'Spotify', iconSource: SOURCE_ICON_MAP.spotify };
  }
  if (normalized === 'local') {
    return { id: 'local', label: 'Local' };
  }
  return {
    id: normalized.replace(/[^a-z0-9]+/g, '-'),
    label: toTitleCase(normalized),
  };
};

const collectSourceDescriptors = (
  ...candidates: Array<readonly (string | null | undefined)[] | string | null | undefined>
): MobileHomePersonalizationSourceDescriptor[] => {
  const descriptors: MobileHomePersonalizationSourceDescriptor[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const values = Array.isArray(candidate) ? candidate : [candidate];
    for (const value of values) {
      const descriptor = resolveSourceDescriptor(value);
      if (!descriptor || seen.has(descriptor.id)) {
        continue;
      }
      seen.add(descriptor.id);
      descriptors.push(descriptor);
    }
  }
  return descriptors;
};

const normalizeBackgroundItem = (
  item: HomeBackgroundPersonalization
): HomeBackgroundPersonalization => ({
  ...item,
  ...(mergeSourceTypes(item.sourceTypes, item.imageGenProvider, item.provider)
    ? { sourceTypes: mergeSourceTypes(item.sourceTypes, item.imageGenProvider, item.provider) }
    : {}),
});

const normalizeMusicItem = (item: HomeMusicPersonalization): HomeMusicPersonalization => ({
  ...item,
  ...(mergeSourceTypes(
    item.sourceTypes,
    item.provider,
    item.source === 'spotify' || item.spotifyTrackUrl ? 'spotify' : undefined
  )
    ? {
        sourceTypes: mergeSourceTypes(
          item.sourceTypes,
          item.provider,
          item.source === 'spotify' || item.spotifyTrackUrl ? 'spotify' : undefined
        ),
      }
    : {}),
});

export const normalizeHomePersonalizationSources = (
  personalization: HomePersonalization | null
): HomePersonalization | null => {
  if (!personalization) {
    return null;
  }
  return {
    ...personalization,
    ...(Array.isArray(personalization.backgrounds)
      ? { backgrounds: personalization.backgrounds.map(normalizeBackgroundItem) }
      : {}),
    ...(Array.isArray(personalization.music)
      ? { music: personalization.music.map(normalizeMusicItem) }
      : {}),
  };
};

export const collectBackgroundSourceDescriptors = (
  background?: Pick<
    HomeBackgroundPersonalization,
    'sourceTypes' | 'imageGenProvider' | 'provider'
  > | null
): MobileHomePersonalizationSourceDescriptor[] =>
  collectSourceDescriptors(
    background?.sourceTypes,
    background?.imageGenProvider,
    background?.provider
  );

export const buildGenerationPromptLabel = (
  primarySource?: MobileHomePersonalizationSourceDescriptor | null
): string => (primarySource ? `${primarySource.label} Prompt` : 'Generation Prompt');

export function MobileHomeSourceInline({
  source,
  text,
  textStyle,
  containerStyle,
  iconSize = 14,
}: {
  source?: MobileHomePersonalizationSourceDescriptor | null;
  text?: string | null;
  textStyle?: StyleProp<TextStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  iconSize?: number;
}) {
  if (!source && !text) {
    return null;
  }

  return (
    <View style={[styles.inlineRow, containerStyle]}>
      {source?.iconSource ? (
        <Image
          source={source.iconSource}
          style={[
            {
              width: iconSize,
              height: iconSize,
              borderRadius: Math.max(4, Math.round(iconSize * 0.32)),
              borderWidth: 0.75,
              borderColor: source.needsSolidIconBackground
                ? 'rgba(255,255,255,0.24)'
                : 'rgba(255,255,255,0.18)',
            },
            source.needsSolidIconBackground
              ? {
                  backgroundColor: 'rgba(255,255,255,0.98)',
                  padding: Math.max(1, Math.round(iconSize * 0.08)),
                }
              : null,
          ]}
          resizeMode="contain"
        />
      ) : source ? (
        <Text style={styles.inlineFallback}>{source.label.slice(0, 1)}</Text>
      ) : null}
      {text ? <Text style={textStyle}>{text}</Text> : null}
    </View>
  );
}

export function MobileHomeSourceList({
  sources,
  textStyle,
  containerStyle,
}: {
  sources?: readonly MobileHomePersonalizationSourceDescriptor[] | null;
  textStyle?: StyleProp<TextStyle>;
  containerStyle?: StyleProp<ViewStyle>;
}) {
  if (!sources || sources.length === 0) {
    return null;
  }

  return (
    <View style={[styles.listWrap, containerStyle]}>
      {sources.map(source => (
        <MobileHomeSourceInline
          key={source.id}
          source={source}
          text={source.label}
          textStyle={textStyle}
          containerStyle={styles.listItem}
          iconSize={13}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  inlineFallback: {
    color: 'rgba(255,255,255,0.82)',
    fontSize: 10,
    lineHeight: 12,
    fontWeight: '700',
  },
  listWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  listItem: {
    marginTop: 0,
  },
});
