import type { AglitCardRailItem } from '@/components/aglit/AglitCardRail';
import type { HomePersonalization } from '@aglit-ai/types';
import { Newspaper, Sparkles } from 'lucide-react';

export type SampledLibraryPhoto = {
  filePath: string;
  assetUrl: string;
  locationLabel?: string;
  caption?: string;
};

type SuggestionSelection = {
  message: string;
  photo?: SampledLibraryPhoto;
  enableAutopilot?: boolean;
};

type SuggestionBuilderOptions = {
  photos: SampledLibraryPhoto[];
  taskItems: AglitCardRailItem[];
};

type PersonalizedSuggestionBuilderOptions = {
  personalization: HomePersonalization | null;
  taskItems: AglitCardRailItem[];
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

const IMAGE_STYLES: ImageStyleDefinition[] = [
  {
    id: 'ghibli',
    label: 'Studio Ghibli',
    prompt: 'Turn this photo into a Studio Ghibli scene.',
  },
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
  {
    id: 'caricature',
    label: 'Caricature',
    prompt: 'Turn this photo into a bold caricature.',
  },
  {
    id: 'watercolor',
    label: 'Watercolor',
    prompt: 'Paint this photo as a soft watercolor postcard.',
  },
  {
    id: 'claymation',
    label: 'Claymation',
    prompt: 'Rebuild this photo as a stop-motion claymation frame.',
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

const toDomainFaviconUrl = (domain: string): string =>
  `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;

export const SUGGESTION_CATEGORY_LABELS = [
  ...IMAGE_STYLES.map(item => item.label),
  ...MUSIC_STYLES.map(item => item.title),
];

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

export const mergeSuggestionStreams = (
  personalizedItems: readonly AglitCardRailItem[],
  randomItems: readonly AglitCardRailItem[],
  maxItems = 10
): AglitCardRailItem[] => {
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

  const blended: AglitCardRailItem[] = [];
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

const createWaveformBars = (seed: string): number[] => {
  const codes = seed.split('').map(char => char.charCodeAt(0));
  return Array.from({ length: 20 }, (_, index) => {
    const code = codes[index % Math.max(codes.length, 1)] ?? 31;
    return 0.24 + ((code + index * 17) % 68) / 100;
  });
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

const createImageRailItem = (
  photo: SampledLibraryPhoto,
  style: ImageStyleDefinition,
  index: number
): AglitCardRailItem => ({
  id: `random-image-${style.id}-${index}`,
  variant: 'image-pill',
  title: style.prompt,
  description: truncate(photo.caption || 'Random photo from your library'),
  imageUrl: photo.assetUrl,
  pillLocation: photo.locationLabel,
  eyebrow: style.label,
});

const createMusicRailItem = (
  style: MusicStyleDefinition,
  variant: ResolvedMusicVariant,
  index: number
): AglitCardRailItem => ({
  id: `random-music-${style.id}-${variant.id}-${index}`,
  variant: 'music-wave',
  title: variant.title,
  description: undefined,
  waveformBars: createWaveformBars(style.id),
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

const createUtilityRailItem = (task: UtilityTaskDefinition, index: number): AglitCardRailItem => ({
  id: `utility-task-${task.id}-${index}`,
  variant: 'news-tile',
  title: task.prompt,
  description: undefined,
  thumbUrl: toDomainFaviconUrl(task.domain),
  icon: Newspaper,
  compact: true,
});

const withMessageHandlers = (
  items: AglitCardRailItem[],
  onSelect: (selection: SuggestionSelection) => void,
  options?: { enableAutopilot?: boolean }
): AglitCardRailItem[] =>
  items.map(item => ({
    ...item,
    compact: true,
    onClick: () =>
      onSelect({ message: item.title, enableAutopilot: options?.enableAutopilot === true }),
  }));

export const DEFAULT_IMAGE_TASK_TEXT = IMAGE_STYLES.slice(0, 5).map(item => item.prompt);
export const DEFAULT_MUSIC_TASK_TEXT = MUSIC_STYLES.slice(0, 3).flatMap(item =>
  item.variants.map(variant => resolveMusicVariant(variant, UTILITY_TASKS[0]).prompt)
);
export const NEWS_SOURCE_TASK_TEXT = UTILITY_TASKS.map(item => item.prompt);

export async function sampleLibraryPhotos(count = 5): Promise<SampledLibraryPhoto[]> {
  const response = await window.electronAPI?.invoke?.('new-chat:sample-photo-library', { count });
  if (!response || response.success !== true || !Array.isArray(response.items)) {
    return [];
  }
  return response.items as SampledLibraryPhoto[];
}

export function buildRandomSuggestionRailItems(
  options: SuggestionBuilderOptions,
  onSelect: (selection: SuggestionSelection) => void
): AglitCardRailItem[] {
  const prioritizedTaskItems = uniqueBy(options.taskItems, item => item.id)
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
  const photos = uniqueBy(options.photos, photo => photo.filePath || photo.assetUrl).slice(0, 5);
  const imageStyles = shuffle(IMAGE_STYLES).slice(0, Math.min(3, photos.length));
  const musicVariants = uniqueBy(
    shuffle(
      MUSIC_STYLES.flatMap(style => {
        const providerTask = sampleOne(UTILITY_TASKS);
        return style.variants.map(variant => ({
          style,
          variant: resolveMusicVariant(
            variant,
            variant.id === 'news-provider' ? providerTask : undefined
          ),
        }));
      })
    ),
    item => `${item.style.id}-${item.variant.id}`
  ).slice(0, 3);
  const utilityTasks = uniqueBy(shuffle(UTILITY_TASKS), task => task.id).slice(
    0,
    prioritizedTaskItems.length > 0 ? 1 : 2
  );

  const imageItems = photos.map((photo, index) => {
    const style = imageStyles[index] ?? IMAGE_STYLES[index % IMAGE_STYLES.length];
    return {
      ...createImageRailItem(photo, style, index),
      onClick: () => onSelect({ message: style.prompt, photo, enableAutopilot: true }),
    };
  });
  const musicItems = musicVariants.map(({ style, variant }, index) => ({
    ...createMusicRailItem(style, variant, index),
    onClick: () =>
      onSelect({
        message: variant.prompt,
        enableAutopilot: true,
      }),
  }));
  const utilityItems = utilityTasks.map(createUtilityRailItem);
  const homeTaskItems = prioritizedTaskItems.map(item => ({
    ...item,
    compact: true,
  }));

  return uniqueBy(
    shuffle(
      withMessageHandlers(homeTaskItems, onSelect)
        .concat(withMessageHandlers(utilityItems, onSelect, { enableAutopilot: true }))
        .concat(imageItems, musicItems)
    ),
    item => item.id
  );
}

export function buildPersonalizedSuggestionRailItems(
  options: PersonalizedSuggestionBuilderOptions,
  onSelect: (selection: SuggestionSelection) => void
): AglitCardRailItem[] {
  const utility = uniqueBy(options.taskItems, item => item.id)
    .filter(item => item.isPersonalized === true)
    .slice(0, 5)
    .map(item => ({
      ...item,
      eyebrow: item.eyebrow,
      icon: item.icon || Sparkles,
    }));

  return uniqueBy(withMessageHandlers(utility, onSelect), item => item.id);
}
