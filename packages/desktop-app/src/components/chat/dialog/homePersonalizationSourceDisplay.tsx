import type { HomeBackgroundPersonalization, HomeMusicPersonalization } from '@aglit-ai/types';

import { getAssetPath } from '../../../utils/assets';

export interface HomePersonalizationSourceDescriptor {
  id: string;
  label: string;
  iconSrc?: string;
  needsSolidIconBackground?: boolean;
}

const SOURCE_ICON_MAP: Record<string, string | undefined> = {
  chatgpt: getAssetPath('openai-favicon.png'),
  gemini: getAssetPath('gemini.png'),
  grok: getAssetPath('grok.png'),
  claude: getAssetPath('claude.png'),
  qwen: getAssetPath('qwen.png'),
  copilot: getAssetPath('copilot.png'),
  suno: getAssetPath('suno.png'),
  spotify: getAssetPath('spotify.svg'),
};

const normalizeText = (value?: string | null): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized || undefined;
};

const titleCaseSourceLabel = (value: string): string =>
  value
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map(token => token.slice(0, 1).toUpperCase() + token.slice(1))
    .join(' ');

const resolveHomeSourceType = (
  value?: string | null
): HomePersonalizationSourceDescriptor | null => {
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
    return {
      id: 'chatgpt',
      label: 'ChatGPT',
      iconSrc: SOURCE_ICON_MAP.chatgpt,
    };
  }
  if (normalized.includes('gemini') || normalized === 'google') {
    return {
      id: 'gemini',
      label: 'Gemini',
      iconSrc: SOURCE_ICON_MAP.gemini,
    };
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
      iconSrc: SOURCE_ICON_MAP.grok,
      needsSolidIconBackground: true,
    };
  }
  if (normalized.includes('claude') || normalized === 'anthropic') {
    return {
      id: 'claude',
      label: 'Claude',
      iconSrc: SOURCE_ICON_MAP.claude,
    };
  }
  if (
    normalized.includes('copilot') ||
    normalized === 'github' ||
    normalized === 'github copilot'
  ) {
    return {
      id: 'copilot',
      label: 'GitHub Copilot',
      iconSrc: SOURCE_ICON_MAP.copilot,
    };
  }
  if (normalized.includes('qwen') || normalized === 'tongyi') {
    return {
      id: 'qwen',
      label: 'Qwen',
      iconSrc: SOURCE_ICON_MAP.qwen,
    };
  }
  if (normalized.includes('suno') || normalized.includes('custom_web_suno')) {
    return {
      id: 'suno',
      label: 'Suno',
      iconSrc: SOURCE_ICON_MAP.suno,
    };
  }
  if (normalized.includes('spotify')) {
    return {
      id: 'spotify',
      label: 'Spotify',
      iconSrc: SOURCE_ICON_MAP.spotify,
    };
  }
  if (normalized === 'local') {
    return {
      id: 'local',
      label: 'Local',
    };
  }

  return {
    id: normalized.replace(/[^a-z0-9]+/g, '-'),
    label: titleCaseSourceLabel(normalized),
  };
};

const collectSourceDescriptors = (
  ...candidates: Array<readonly (string | null | undefined)[] | string | null | undefined>
): HomePersonalizationSourceDescriptor[] => {
  const descriptors: HomePersonalizationSourceDescriptor[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const values = Array.isArray(candidate) ? candidate : [candidate];
    for (const value of values) {
      const descriptor = resolveHomeSourceType(value);
      if (!descriptor || seen.has(descriptor.id)) {
        continue;
      }
      seen.add(descriptor.id);
      descriptors.push(descriptor);
    }
  }

  return descriptors;
};

export const collectBackgroundSourceDescriptors = (
  background?: Pick<
    HomeBackgroundPersonalization,
    'sourceTypes' | 'imageGenProvider' | 'provider'
  > | null
): HomePersonalizationSourceDescriptor[] =>
  collectSourceDescriptors(
    background?.sourceTypes,
    background?.imageGenProvider,
    background?.provider
  );

export const collectMusicSourceDescriptors = (
  track?: Pick<HomeMusicPersonalization, 'sourceTypes' | 'provider' | 'source'> | null
): HomePersonalizationSourceDescriptor[] =>
  collectSourceDescriptors(
    track?.sourceTypes,
    track?.provider,
    track?.source === 'spotify' ? 'spotify' : undefined
  );

export const buildGenerationPromptLabel = (
  primarySource?: HomePersonalizationSourceDescriptor | null
): string => (primarySource ? `${primarySource.label} Prompt` : 'Generation Prompt');

export function HomeSourceBadge({
  source,
  className,
  showLabel = true,
}: {
  source?: HomePersonalizationSourceDescriptor | null;
  className?: string;
  showLabel?: boolean;
}) {
  if (!source) {
    return null;
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 text-[11px] font-medium text-white/88 ${className ?? ''}`.trim()}
      title={source.label}
    >
      {source.iconSrc ? (
        <img
          src={source.iconSrc}
          alt=""
          className={`h-3.5 w-3.5 shrink-0 rounded-[5px] border object-contain ${
            source.needsSolidIconBackground ? 'border-white/24 bg-white p-[1px]' : 'border-white/16'
          }`}
        />
      ) : (
        <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[9px] uppercase text-white/82">
          {source.label.slice(0, 1)}
        </span>
      )}
      {showLabel ? <span>{source.label}</span> : null}
    </span>
  );
}

export function HomeSourceChips({
  sources,
  className,
}: {
  sources?: readonly HomePersonalizationSourceDescriptor[] | null;
  className?: string;
}) {
  if (!sources || sources.length === 0) {
    return null;
  }

  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${className ?? ''}`.trim()}>
      {sources.map(source => (
        <HomeSourceBadge key={source.id} source={source} />
      ))}
    </div>
  );
}
