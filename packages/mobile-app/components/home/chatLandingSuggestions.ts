import type {
  HomeBackgroundPersonalization,
  HomeMusicPersonalization,
  HomePersonalization,
} from './homePersonalizationSourceDisplay';
import type { LucideIcon } from 'lucide-react-native';
import { Music4, Newspaper, Sparkles } from 'lucide-react-native';

export type MobileChatLandingSuggestionVariant =
  | 'default'
  | 'compact'
  | 'image-pill'
  | 'music-wave'
  | 'news-tile';

export type MobileChatLandingMusicPreview = {
  title: string;
  prompt?: string;
  artist?: string;
  audioUrl?: string;
  albumArtUrl?: string;
};

export type MobileChatLandingSuggestionItem = {
  id: string;
  title: string;
  description?: string;
  eyebrow?: string;
  actionLabel?: string;
  icon?: LucideIcon;
  imageUrl?: string;
  backgroundImageUrl?: string;
  thumbUrl?: string;
  centerContent?: boolean;
  compact?: boolean;
  italicTitle?: boolean;
  disabled?: boolean;
  pillLocation?: string;
  variant: MobileChatLandingSuggestionVariant;
  waveformBars?: number[];
  isPersonalized?: boolean;
  musicPreview?: MobileChatLandingMusicPreview;
  onPress: () => void;
};

export type MobileChatLandingTaskItem = {
  id: string;
  title: string;
  description?: string;
  eyebrow?: string;
  actionLabel?: string;
  icon?: LucideIcon;
  imageUrl?: string;
  thumbUrl?: string;
  centerContent?: boolean;
  compact?: boolean;
  italicTitle?: boolean;
  disabled?: boolean;
  isPersonalized?: boolean;
  onPress: () => void;
};

type ImageStyleDefinition = {
  id: string;
  label: string;
  prompt: string;
};

type MusicStyleDefinition = {
  id: string;
  title: string;
  variants: {
    id: string;
    title: string;
    prompt: string;
  }[];
};

type ResolvedMusicVariant = {
  id: string;
  title: string;
  prompt: string;
};

type UtilityTaskDefinition = {
  id: string;
  title: string;
  prompt: string;
  domain: string;
};

type SuggestionSelection = {
  message: string;
};

type RandomSuggestionBuilderOptions = {
  photos: HomeBackgroundPersonalization[];
  taskItems: MobileChatLandingTaskItem[];
};

type PersonalizedSuggestionBuilderOptions = {
  personalization: HomePersonalization | null;
  taskItems: MobileChatLandingTaskItem[];
};

const PERSONALIZED_TASK_BATCH_LIMIT = 4;
const PERSONALIZED_BACKGROUND_SAMPLE_POOL_LIMIT = 12;
const IMAGE_STYLES: ImageStyleDefinition[] = [
  { id: 'ghibli', label: 'Studio Ghibli', prompt: 'Turn this photo into a Studio Ghibli scene.' },
  {
    id: 'picasso',
    label: 'Picasso Cubist',
    prompt: 'Reimagine this photo as a playful Picasso portrait.',
  },
  {
    id: 'pokemon',
    label: 'Pokemon Card',
    prompt: 'Make this photo look like a vintage Pokemon card illustration.',
  },
  { id: 'caricature', label: 'Caricature', prompt: 'Turn this photo into a bold caricature.' },
  {
    id: 'watercolor',
    label: 'Watercolor',
    prompt: 'Paint this photo as a soft watercolor postcard.',
  },
  {
    id: 'van-gogh',
    label: 'Van Gogh',
    prompt:
      'Transform this photo into a Van Gogh-inspired painting with expressive swirling brushstrokes and luminous color contrast.',
  },
  {
    id: 'anime-poster',
    label: 'Anime Poster',
    prompt: 'Turn this photo into a dramatic anime movie poster.',
  },
  {
    id: 'film-noir',
    label: 'Film Noir',
    prompt: 'Restyle this photo as a moody black-and-white film noir still.',
  },
  {
    id: 'travel-poster',
    label: 'Travel Poster',
    prompt: 'Convert this photo into a vintage travel poster.',
  },
  {
    id: 'pencil-sketch',
    label: 'Pencil Sketch',
    prompt: 'Redraw this photo as a detailed pencil sketch.',
  },
  {
    id: 'oil-painting',
    label: 'Oil Painting',
    prompt: 'Turn this photo into a rich oil painting.',
  },
  {
    id: 'cyberpunk',
    label: 'Cyberpunk Neon',
    prompt: 'Transform this photo into a neon cyberpunk scene.',
  },
  {
    id: 'editorial',
    label: 'Fashion Editorial',
    prompt: 'Restage this photo like a glossy fashion editorial.',
  },
  {
    id: 'storybook',
    label: 'Storybook',
    prompt: 'Illustrate this photo as a whimsical storybook page.',
  },
  {
    id: 'polaroid',
    label: 'Retro Polaroid',
    prompt: 'Restyle this photo as a warm retro polaroid.',
  },
];

const MUSIC_STYLES: MusicStyleDefinition[] = [
  {
    id: 'opera',
    title: 'Opera',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make an opera-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a dramatic opera aria.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make an opera-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a dramatic opera aria.',
      },
    ],
  },
  {
    id: 'jazz',
    title: 'Jazz',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make a jazz-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a smoky late-night jazz track.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a jazz-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a smoky late-night jazz track.',
      },
    ],
  },
  {
    id: 'indie-pop',
    title: 'Indie Pop',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make an indie-pop-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into an upbeat indie-pop anthem.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make an indie-pop-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into an upbeat indie-pop anthem.',
      },
    ],
  },
  {
    id: 'lofi',
    title: 'Lo-Fi Chillhop',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make a lo-fi chillhop-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a mellow lo-fi chillhop loop.',
      },
      {
        id: 'news-provider',
        title:
          'Find the top article from {provider} and make a lo-fi chillhop-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a mellow lo-fi chillhop loop.',
      },
    ],
  },
  {
    id: 'cinematic',
    title: 'Cinematic Score',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make a cinematic-score-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a sweeping cinematic score.',
      },
      {
        id: 'news-provider',
        title:
          'Find the top article from {provider} and make a cinematic-score-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a sweeping cinematic score.',
      },
    ],
  },
  {
    id: 'soul',
    title: 'Soul Ballad',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make a soul-ballad-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a soulful ballad.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a soul-ballad-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a soulful ballad.',
      },
    ],
  },
  {
    id: 'bossa',
    title: 'Bossa Nova',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make a bossa-nova-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a breezy bossa nova song.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a bossa-nova-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a breezy bossa nova song.',
      },
    ],
  },
  {
    id: 'gospel',
    title: 'Gospel Choir',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make a gospel-choir-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a lifted gospel choir piece.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a gospel-choir-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a lifted gospel choir piece.',
      },
    ],
  },
  {
    id: 'folk',
    title: 'Acoustic Folk',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make an acoustic-folk-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into an intimate acoustic folk song.',
      },
      {
        id: 'news-provider',
        title:
          'Find the top article from {provider} and make an acoustic-folk-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into an intimate acoustic folk song.',
      },
    ],
  },
  {
    id: 'edm',
    title: 'EDM Festival',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make an EDM-festival-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a festival EDM drop.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make an EDM-festival-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a festival EDM drop.',
      },
    ],
  },
  {
    id: 'synthwave',
    title: 'Synthwave',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make a synthwave-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a neon synthwave track.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a synthwave-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a neon synthwave track.',
      },
    ],
  },
  {
    id: 'country-pop',
    title: 'Country-Pop Chorus',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make a country-pop-styled song.',
        prompt:
          'Listen to me sing and use Suno to turn this into a country-pop chorus. If you need more audio from me first, start audio recording and then use the request clarification action to tell me to say "stop recording" when I am done.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a country-pop-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a country-pop chorus.',
      },
    ],
  },
  {
    id: 'rnb',
    title: 'R&B Slow Jam',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make an R&B-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a velvet R&B slow jam.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make an R&B-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a velvet R&B slow jam.',
      },
    ],
  },
  {
    id: 'rock',
    title: 'Rock Anthem',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make a rock-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a big rock anthem.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a rock-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a big rock anthem.',
      },
    ],
  },
  {
    id: 'latin-pop',
    title: 'Latin Pop',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make a Latin-pop-styled song.',
        prompt: 'Listen to me sing and use Suno to turn this into a bright Latin pop song.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a Latin-pop-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Suno to turn it into a bright Latin pop song.',
      },
    ],
  },
];

const UTILITY_TASKS: UtilityTaskDefinition[] = [
  {
    id: 'fox-news',
    title: 'Fox News',
    prompt: 'Summarize the latest on Fox News with our custom tools.',
    domain: 'foxnews.com',
  },
  {
    id: 'yahoo-news',
    title: 'Yahoo News',
    prompt: 'Summarize the latest on Yahoo News with our custom tools.',
    domain: 'news.yahoo.com',
  },
  {
    id: 'cnn',
    title: 'CNN',
    prompt: 'Summarize the latest on CNN with our custom tools.',
    domain: 'cnn.com',
  },
  {
    id: 'reuters',
    title: 'Reuters',
    prompt: 'Summarize the latest on Reuters with our custom tools.',
    domain: 'reuters.com',
  },
  {
    id: 'ap-news',
    title: 'AP News',
    prompt: 'Summarize the latest on AP News with our custom tools.',
    domain: 'apnews.com',
  },
  {
    id: 'bbc-news',
    title: 'BBC News',
    prompt: 'Summarize the latest on BBC News with our custom tools.',
    domain: 'bbc.com',
  },
  {
    id: 'npr',
    title: 'NPR',
    prompt: 'Summarize the latest on NPR with our custom tools.',
    domain: 'npr.org',
  },
  {
    id: 'cnbc',
    title: 'CNBC',
    prompt: 'Summarize the latest on CNBC with our custom tools.',
    domain: 'cnbc.com',
  },
  {
    id: 'bloomberg',
    title: 'Bloomberg',
    prompt: 'Summarize the latest on Bloomberg with our custom tools.',
    domain: 'bloomberg.com',
  },
  {
    id: 'nyt',
    title: 'The New York Times',
    prompt: 'Summarize the latest on The New York Times with our custom tools.',
    domain: 'nytimes.com',
  },
  {
    id: 'wsj',
    title: 'The Wall Street Journal',
    prompt: 'Summarize the latest on The Wall Street Journal with our custom tools.',
    domain: 'wsj.com',
  },
  {
    id: 'washington-post',
    title: 'The Washington Post',
    prompt: 'Summarize the latest on The Washington Post with our custom tools.',
    domain: 'washingtonpost.com',
  },
  {
    id: 'usa-today',
    title: 'USA Today',
    prompt: 'Summarize the latest on USA Today with our custom tools.',
    domain: 'usatoday.com',
  },
  {
    id: 'abc-news',
    title: 'ABC News',
    prompt: 'Summarize the latest on ABC News with our custom tools.',
    domain: 'abcnews.go.com',
  },
  {
    id: 'cbs-news',
    title: 'CBS News',
    prompt: 'Summarize the latest on CBS News with our custom tools.',
    domain: 'cbsnews.com',
  },
  {
    id: 'nbc-news',
    title: 'NBC News',
    prompt: 'Summarize the latest on NBC News with our custom tools.',
    domain: 'nbcnews.com',
  },
  {
    id: 'politico',
    title: 'Politico',
    prompt: 'Summarize the latest on Politico with our custom tools.',
    domain: 'politico.com',
  },
  {
    id: 'axios',
    title: 'Axios',
    prompt: 'Summarize the latest on Axios with our custom tools.',
    domain: 'axios.com',
  },
  {
    id: 'the-hill',
    title: 'The Hill',
    prompt: 'Summarize the latest on The Hill with our custom tools.',
    domain: 'thehill.com',
  },
  {
    id: 'guardian',
    title: 'The Guardian',
    prompt: 'Summarize the latest on The Guardian with our custom tools.',
    domain: 'theguardian.com',
  },
  {
    id: 'financial-times',
    title: 'Financial Times',
    prompt: 'Summarize the latest on Financial Times with our custom tools.',
    domain: 'ft.com',
  },
  {
    id: 'la-times',
    title: 'Los Angeles Times',
    prompt: 'Summarize the latest on Los Angeles Times with our custom tools.',
    domain: 'latimes.com',
  },
  {
    id: 'al-jazeera',
    title: 'Al Jazeera',
    prompt: 'Summarize the latest on Al Jazeera with our custom tools.',
    domain: 'aljazeera.com',
  },
];

const FALLBACK_PERSONALIZED_MUSIC_NAMES = [
  'Late Night Drive',
  'Fresh Start',
  'Cloud City',
  'Sunday Reset',
  'Neon Focus',
];

const toDomainFaviconUrl = (domain: string): string =>
  `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;

const normalizePrompt = (value: string | undefined | null): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > 0 ? normalized : undefined;
};

const appendBatchKey = (id: string, batchKey: string): string => `${id}-${batchKey}`;

const shuffle = <T>(items: readonly T[]): T[] => {
  const next = [...items];
  for (let index = next.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
  }
  return next;
};

const uniqueBy = <T>(items: readonly T[], getKey: (item: T) => string): T[] => {
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const item of items) {
    const key = getKey(item).trim().toLowerCase();
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(item);
  }
  return deduped;
};

const sampleOne = <T>(items: readonly T[]): T | undefined => {
  if (items.length === 0) {
    return undefined;
  }
  return items[Math.floor(Math.random() * items.length)];
};

const truncate = (value: string | undefined, max = 88): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim();
  if (!normalized) {
    return undefined;
  }
  return normalized.length > max ? `${normalized.slice(0, max - 3).trimEnd()}...` : normalized;
};

const resolveBackgroundPreviewUrl = (
  item: Pick<
    HomeBackgroundPersonalization,
    'thumbnailAssetUrl' | 'originalPhotoAssetUrl' | 'assetUrl'
  >
): string | undefined => normalizePrompt(item.assetUrl) || normalizePrompt(item.thumbnailAssetUrl);

const isStrongPersonalizedMusicItem = (item: HomeMusicPersonalization): boolean =>
  Boolean(
    normalizePrompt(item.title) ||
    normalizePrompt(item.prompt) ||
    normalizePrompt(item.artist) ||
    normalizePrompt(item.albumArtAssetUrl) ||
    normalizePrompt(item.albumArtUrl)
  );

const isStrongPersonalizedBackgroundItem = (item: HomeBackgroundPersonalization): boolean =>
  Boolean(
    normalizePrompt(item.prompt) ||
    normalizePrompt(item.locationLabel) ||
    normalizePrompt(item.specialEventLabel) ||
    normalizePrompt(item.thumbnailAssetUrl) ||
    normalizePrompt(item.assetUrl) ||
    item.source === 'generated' ||
    item.source === 'photo_edit' ||
    (normalizePrompt(item.provider) && normalizePrompt(item.provider)?.toLowerCase() !== 'local')
  );

const buildPersonalizedMusicName = (item: HomeMusicPersonalization, index: number): string => {
  const normalizedTitle = normalizePrompt(item.title);
  if (normalizedTitle && normalizedTitle.length >= 2) {
    return normalizedTitle;
  }
  const normalizedPrompt = normalizePrompt(item.prompt);
  if (normalizedPrompt) {
    const simplified = normalizedPrompt
      .replace(/^listen to me sing and /i, '')
      .replace(/^find the top article from .+? and /i, '')
      .replace(/^use suno to /i, '')
      .replace(/\.$/, '')
      .trim();
    if (simplified.length >= 4) {
      return simplified.charAt(0).toUpperCase() + simplified.slice(1);
    }
  }
  return FALLBACK_PERSONALIZED_MUSIC_NAMES[index % FALLBACK_PERSONALIZED_MUSIC_NAMES.length]!;
};

const buildBackgroundCardTitle = (
  prompt: string | undefined,
  locationLabel: string | undefined
): string => {
  const normalizedPrompt = normalizePrompt(prompt);
  const normalizedLocation = normalizePrompt(locationLabel);
  if (normalizedPrompt) {
    return normalizedPrompt;
  }
  if (normalizedLocation) {
    return `Cinematic remix from my ${normalizedLocation} photos`;
  }
  return 'Cinematic remix from one of my best recent photos';
};

export const createSuggestionWaveformBars = (seed: string): number[] => {
  const codes = seed.split('').map(char => char.charCodeAt(0));
  return Array.from({ length: 20 }, (_, index) => {
    const code = codes[index % Math.max(codes.length, 1)] ?? 31;
    return 0.24 + ((code + index * 17) % 68) / 100;
  });
};

const createImageRailItem = (
  photo: HomeBackgroundPersonalization,
  style: ImageStyleDefinition,
  index: number,
  batchKey: string
): MobileChatLandingSuggestionItem => {
  const previewUrl = resolveBackgroundPreviewUrl(photo);
  return {
    id: appendBatchKey(`random-image-${style.id}-${index}`, batchKey),
    variant: 'image-pill',
    title: style.prompt,
    eyebrow: style.label,
    imageUrl: previewUrl,
    backgroundImageUrl: previewUrl,
    pillLocation: photo.locationLabel,
    onPress: () => {},
  };
};

const createMusicRailItem = (
  style: MusicStyleDefinition,
  variant: ResolvedMusicVariant,
  index: number,
  batchKey: string
): MobileChatLandingSuggestionItem => ({
  id: appendBatchKey(`random-music-${style.id}-${variant.id}-${index}`, batchKey),
  variant: 'music-wave',
  title: variant.title,
  description: 'Runs when you tap this card.',
  waveformBars: createSuggestionWaveformBars(style.id),
  icon: Music4,
  onPress: () => {},
});

const resolveMusicVariant = (
  variant: MusicStyleDefinition['variants'][number],
  providerTask?: UtilityTaskDefinition
): ResolvedMusicVariant => {
  const providerName = providerTask?.title ?? 'Yahoo News';
  return {
    id: `${variant.id}-${providerTask?.id ?? 'default'}`,
    title: variant.title.replace(/\{provider\}/g, providerName),
    prompt: variant.prompt.replace(/\{provider\}/g, providerName),
  };
};

const createUtilityRailItem = (
  task: UtilityTaskDefinition,
  index: number,
  batchKey: string
): MobileChatLandingSuggestionItem => ({
  id: appendBatchKey(`utility-task-${task.id}-${index}`, batchKey),
  variant: 'news-tile',
  title: task.prompt,
  description: 'Runs when you tap this card.',
  thumbUrl: toDomainFaviconUrl(task.domain),
  icon: Newspaper,
  compact: true,
  onPress: () => {},
});

const withMessageHandlers = (
  items: MobileChatLandingSuggestionItem[],
  onSelect: (selection: SuggestionSelection) => void
): MobileChatLandingSuggestionItem[] =>
  items.map(item => ({
    ...item,
    compact: item.compact ?? true,
    onPress: () => onSelect({ message: item.title }),
  }));

export const mergeChatLandingSuggestionStreams = (
  personalizedItems: readonly MobileChatLandingSuggestionItem[],
  randomItems: readonly MobileChatLandingSuggestionItem[],
  maxItems = 10
): MobileChatLandingSuggestionItem[] => {
  const personalized = uniqueBy(
    personalizedItems
      .filter(item => item.isPersonalized === true)
      .map(item => ({ ...item, isPersonalized: true })),
    item => item.id
  );
  const random = uniqueBy(randomItems, item => item.id);

  if (personalized.length === 0) {
    return random.slice(0, maxItems);
  }

  const personalizedTarget = Math.min(personalized.length, Math.max(1, Math.ceil(maxItems * 0.4)));
  const randomTarget = Math.min(random.length, Math.max(1, maxItems - personalizedTarget));

  const blended: MobileChatLandingSuggestionItem[] = [];
  const personalizedSlice = personalized.slice(0, personalizedTarget);
  const randomSlice = random.slice(0, randomTarget);
  const maxLength = Math.max(personalizedSlice.length, randomSlice.length);

  for (let index = 0; index < maxLength; index += 1) {
    const personalizedItem = personalizedSlice[index];
    const randomItem = randomSlice[index];
    if (personalizedItem) {
      blended.push(personalizedItem);
    }
    if (randomItem) {
      blended.push(randomItem);
    }
  }

  const remaining = uniqueBy(
    [...personalized.slice(personalizedTarget), ...random.slice(randomTarget)],
    item => item.id
  );

  return uniqueBy([...blended, ...remaining], item => item.id).slice(0, maxItems);
};

export const buildRandomChatLandingSuggestionItems = (
  options: RandomSuggestionBuilderOptions,
  onSelect: (selection: SuggestionSelection) => void,
  batchKey = 'default'
): MobileChatLandingSuggestionItem[] => {
  const prioritizedTaskItems = uniqueBy(
    options.taskItems.filter(item => item.isPersonalized !== true),
    item => item.id
  )
    .sort((left, right) => {
      const leftTitle = left.title.trim().toLowerCase();
      const rightTitle = right.title.trim().toLowerCase();
      const leftScore =
        (leftTitle.includes('brief') ? 3 : 0) +
        (leftTitle.includes('digest') ? 2 : 0) +
        (typeof left.imageUrl === 'string' && left.imageUrl.trim().length > 0 ? 1 : 0);
      const rightScore =
        (rightTitle.includes('brief') ? 3 : 0) +
        (rightTitle.includes('digest') ? 2 : 0) +
        (typeof right.imageUrl === 'string' && right.imageUrl.trim().length > 0 ? 1 : 0);
      if (leftScore !== rightScore) {
        return rightScore - leftScore;
      }
      return leftTitle.localeCompare(rightTitle);
    })
    .slice(0, 4);
  const photos = shuffle(uniqueBy(options.photos, photo => photo.filePath || photo.assetUrl)).slice(
    0,
    5
  );
  const imageStyles = shuffle(IMAGE_STYLES).slice(0, Math.min(3, photos.length));
  const newsMusicVariants = uniqueBy(
    shuffle(
      MUSIC_STYLES.map(style => {
        const providerTask = sampleOne(UTILITY_TASKS) ?? UTILITY_TASKS[0];
        return {
          style,
          variant: resolveMusicVariant(
            style.variants.find(entry => entry.id === 'news-provider')!,
            providerTask
          ),
        };
      })
    ),
    item => `${item.style.id}-${item.variant.id}-${item.variant.title}`
  ).slice(0, 1);
  const listenMusicVariants = uniqueBy(
    shuffle(
      MUSIC_STYLES.map(style => ({
        style,
        variant: resolveMusicVariant(style.variants.find(entry => entry.id === 'listen')!),
      }))
    ),
    item => `${item.style.id}-${item.variant.id}`
  ).slice(0, 3);
  const musicVariants = shuffle([...listenMusicVariants, ...newsMusicVariants]).slice(0, 4);
  const utilityTasks = uniqueBy(shuffle(UTILITY_TASKS), task => task.id).slice(
    0,
    prioritizedTaskItems.length > 0 ? 1 : 2
  );

  const imageItems = photos.map((photo, index) => {
    const style = imageStyles[index] ?? IMAGE_STYLES[index % IMAGE_STYLES.length];
    return {
      ...createImageRailItem(photo, style, index, batchKey),
      onPress: () => onSelect({ message: style.prompt }),
    };
  });
  const musicItems = musicVariants.map(({ style, variant }, index) => ({
    ...createMusicRailItem(style, variant, index, batchKey),
    onPress: () => onSelect({ message: variant.prompt }),
  }));
  const utilityItems = utilityTasks.map((task, index) =>
    createUtilityRailItem(task, index, batchKey)
  );
  const homeTaskItems = prioritizedTaskItems.map((item, index) => ({
    ...item,
    id: appendBatchKey(item.id || `task-${index}`, batchKey),
    compact: true,
    variant: 'compact' as const,
    thumbUrl: item.thumbUrl ?? item.imageUrl,
  }));

  return uniqueBy(
    shuffle(
      withMessageHandlers(homeTaskItems, onSelect).concat(
        withMessageHandlers(utilityItems, onSelect),
        imageItems,
        musicItems
      )
    ),
    item => item.id
  );
};

export const buildPersonalizedChatLandingSuggestionItems = (
  options: PersonalizedSuggestionBuilderOptions,
  onSelect: (selection: SuggestionSelection) => void,
  batchKey = 'default'
): MobileChatLandingSuggestionItem[] => {
  const personalizedTaskItems = uniqueBy(options.taskItems, item => item.id)
    .filter(item => item.isPersonalized === true)
    .slice(0, PERSONALIZED_TASK_BATCH_LIMIT)
    .map(item => ({
      ...item,
      id: appendBatchKey(item.id, batchKey),
      compact: true,
      variant: 'compact' as const,
      icon: item.icon || Sparkles,
      thumbUrl: item.thumbUrl ?? item.imageUrl,
    }));

  const musicItems = uniqueBy(options.personalization?.music ?? [], item =>
    [
      normalizePrompt(item.title),
      normalizePrompt(item.filePath),
      normalizePrompt(item.spotifyTrackUrl),
      normalizePrompt(item.assetUrl),
    ]
      .filter(Boolean)
      .join('::')
  )
    .filter(isStrongPersonalizedMusicItem)
    .slice(0, 4)
    .map((item, index) => {
      const musicName = buildPersonalizedMusicName(item, index);
      const audioUrl =
        normalizePrompt(item.assetUrl) ||
        normalizePrompt(item.filePath) ||
        normalizePrompt(item.originalAudioAssetUrl) ||
        normalizePrompt(item.originalAudioFilePath);
      const albumArtUrl =
        normalizePrompt(item.albumArtAssetUrl) || normalizePrompt(item.albumArtUrl) || undefined;
      const prompt = normalizePrompt(item.prompt);
      const artist = normalizePrompt(item.artist);
      const ctaTitle = `Play "${musicName}", a song I wrote for you`;
      return {
        id: appendBatchKey(`personalized-music-${index}`, batchKey),
        variant: 'music-wave' as const,
        title: ctaTitle,
        imageUrl: albumArtUrl,
        thumbUrl: albumArtUrl,
        waveformBars: createSuggestionWaveformBars(musicName),
        compact: true,
        isPersonalized: true,
        icon: Sparkles,
        ...(audioUrl
          ? {
              musicPreview: {
                title: musicName,
                prompt,
                artist,
                audioUrl,
                albumArtUrl,
              },
            }
          : {}),
        onPress: () =>
          onSelect({
            message: prompt || `Play ${musicName}`,
          }),
      } satisfies MobileChatLandingSuggestionItem;
    });

  const rankedBackgrounds = uniqueBy(options.personalization?.backgrounds ?? [], item =>
    [normalizePrompt(item.assetUrl), normalizePrompt(item.filePath)].filter(Boolean).join('::')
  )
    .filter(
      item => Boolean(normalizePrompt(item.assetUrl)) && isStrongPersonalizedBackgroundItem(item)
    )
    .slice(
      0,
      Math.max(
        4,
        Math.min(
          PERSONALIZED_BACKGROUND_SAMPLE_POOL_LIMIT,
          options.personalization?.backgrounds?.length ?? 0
        )
      )
    );

  const backgroundItems = shuffle(rankedBackgrounds)
    .slice(0, 4)
    .map((item, index) => {
      const previewUrl = resolveBackgroundPreviewUrl(item);
      return {
        id: appendBatchKey(`personalized-background-${index}`, batchKey),
        variant: 'image-pill' as const,
        title: buildBackgroundCardTitle(item.prompt, item.locationLabel),
        imageUrl: previewUrl,
        backgroundImageUrl: previewUrl,
        pillLocation: item.locationLabel,
        compact: true,
        isPersonalized: true,
        icon: Sparkles,
        onPress: () =>
          onSelect({
            message:
              'Use one of my best real photos and create a striking cinematic background remix that feels personal, high-quality, and surprising. Avoid generic wallpaper output.',
          }),
      };
    });

  const prioritizedPersonalizedMediaItems: MobileChatLandingSuggestionItem[] = [];
  const personalizedMediaLength = Math.max(backgroundItems.length, musicItems.length);
  for (let index = 0; index < personalizedMediaLength; index += 1) {
    const backgroundItem = backgroundItems[index];
    const musicItem = musicItems[index];
    if (backgroundItem) {
      prioritizedPersonalizedMediaItems.push(backgroundItem);
    }
    if (musicItem) {
      prioritizedPersonalizedMediaItems.push(musicItem);
    }
  }

  return uniqueBy(
    [...prioritizedPersonalizedMediaItems, ...withMessageHandlers(personalizedTaskItems, onSelect)],
    item => item.id
  );
};
