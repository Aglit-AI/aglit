import type { AglitCardRailItem } from '@/components/aglit/AglitCardRail';
import {
  SHARED_PERSONALIZATION_FOOD_SUGGESTIONS,
  SHARED_PERSONALIZATION_IMAGE_STYLES,
  SHARED_PERSONALIZATION_MUSIC_STYLES,
  SHARED_PERSONALIZATION_NEWS_PROVIDERS,
  type HomePersonalization,
} from '@aglit-ai/types';
import { CalendarDays, Music4, Newspaper, Sparkles, Terminal, UtensilsCrossed } from 'lucide-react';
import { executeTool } from '@/hooks/useToolsAPI';

export type SampledLibraryPhoto = {
  filePath: string;
  assetUrl: string;
  fallbackAssetUrl?: string;
  location?: string;
  locationLabel?: string;
  caption?: string;
};

type SuggestionSelection = {
  message: string;
  photo?: SampledLibraryPhoto;
  enableAutopilot?: boolean;
  targetAgentId?: string;
};

type SuggestionBuilderOptions = {
  photos: SampledLibraryPhoto[];
  taskItems: AglitCardRailItem[];
};

type PersonalizedSuggestionBuilderOptions = {
  personalization: HomePersonalization | null;
  taskItems: AglitCardRailItem[];
};

type SuggestionFeedBatchOptions = {
  batchKey: string;
  personalization: HomePersonalization | null;
  photos: SampledLibraryPhoto[];
  taskItems: AglitCardRailItem[];
};

const PERSONALIZED_TASK_BATCH_LIMIT = 10;
const PERSONALIZED_TASK_REPEAT_INTERVAL = 5;
const PERSONALIZED_BACKGROUND_SAMPLE_POOL_LIMIT = 12;

type ImageStyleDefinition = {
  id: string;
  label: string;
  prompt: string;
};

type VideoStyleDefinition = {
  id: string;
  label: string;
  cardTitle: string;
  imageStylePrompt: string;
  videoMotionHint: string;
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
  domain?: string;
  icon?: AglitCardRailItem['icon'];
};

type FoodSuggestionDefinition = {
  id: string;
  category: string;
  doordashTitle: string;
  doordashPrompt: string;
  yelpTitle: string;
  yelpPrompt: string;
};

type EventSuggestionDefinition = {
  id: string;
  category: string;
  title: string;
  prompt: string;
};

const IMAGE_STYLES: readonly ImageStyleDefinition[] = SHARED_PERSONALIZATION_IMAGE_STYLES;

const VIDEO_STYLES: readonly VideoStyleDefinition[] = [
  {
    id: 'ghibli-video',
    label: 'Studio Ghibli',
    cardTitle: 'Animate as a Studio Ghibli scene',
    imageStylePrompt:
      'Turn this photo into a soft, luminous Studio Ghibli-style illustration with warm golden lighting, hand-painted textures, and lush natural detail.',
    videoMotionHint:
      'gentle wind moving through grass and leaves, slow dreamy camera pan, clouds drifting across the sky',
  },
  {
    id: 'watercolor-video',
    label: 'Watercolor',
    cardTitle: 'Animate as a watercolor painting',
    imageStylePrompt:
      'Transform this photo into a loose hand-painted watercolor illustration with expressive pigment blooms, soft edges, and a travel-journal feel.',
    videoMotionHint:
      'watercolor ink bleeding softly at the edges, gentle ripple across the surface, light breeze',
  },
  {
    id: 'anime-video',
    label: 'Anime',
    cardTitle: 'Animate as a dramatic anime scene',
    imageStylePrompt:
      'Redraw this photo as a cinematic anime scene with vivid cel-shading, dramatic rim lighting, and a bold color palette.',
    videoMotionHint:
      'dynamic slow-motion camera pan, dramatic lighting shift, wind sweeping through hair and fabric',
  },
  {
    id: 'cyberpunk-video',
    label: 'Cyberpunk Neon',
    cardTitle: 'Animate as a cyberpunk neon scene',
    imageStylePrompt:
      'Transform this photo into a glowing neon cyberpunk scene with rain-slicked streets, electric signage, and deep contrast between shadow and vivid light.',
    videoMotionHint:
      'neon lights flickering, rain falling in slow motion, fog drifting through the frame, slow zoom-in',
  },
  {
    id: 'van-gogh-video',
    label: 'Van Gogh',
    cardTitle: 'Animate as a Van Gogh sequence',
    imageStylePrompt:
      'Transform this photo into a Van Gogh-inspired painting with expressive swirling brushstrokes, luminous color contrast, and post-impressionist texture.',
    videoMotionHint:
      'swirling brushstroke motion, subtle paint texture flow, and dynamic directional light drift',
  },
  {
    id: 'oil-painting-video',
    label: 'Oil Painting',
    cardTitle: 'Animate as a living oil painting',
    imageStylePrompt:
      'Transform this photo into a richly textured oil painting with visible brushstrokes, deep saturated tones, and painterly depth of field.',
    videoMotionHint:
      'painterly ripple slowly spreading across the canvas, brushstrokes shifting at the edges, light changing subtly',
  },
];

const MUSIC_STYLES: readonly MusicStyleDefinition[] = SHARED_PERSONALIZATION_MUSIC_STYLES;

const UTILITY_TASKS: readonly UtilityTaskDefinition[] = SHARED_PERSONALIZATION_NEWS_PROVIDERS.map(
  provider => ({
    id: provider.id,
    title: provider.title,
    prompt: `Summarize the latest on ${provider.title} with our custom tools.`,
    domain: provider.domain,
  })
);

const TERMINAL_UTILITY_TASKS: UtilityTaskDefinition[] = [
  {
    id: 'what-is-using-up-disk-space',
    title: 'What is using up disk space?',
    prompt: 'What is using up disk space?',
    icon: Terminal,
  },
  {
    id: 'summarize-latest-pdf',
    title: 'Summarize the last PDF in my Downloads',
    prompt: 'Summarize the last PDF in my Downloads.',
    icon: Terminal,
  },
  {
    id: 'summarize-latest-desktop-pdf',
    title: 'Summarize the last PDF on my Desktop',
    prompt: 'Summarize the last PDF on my Desktop.',
    icon: Terminal,
  },
  {
    id: 'extract-latest-pdf-action-items',
    title: 'Pull the action items out of the last PDF I downloaded',
    prompt: 'Pull the action items out of the last PDF I downloaded.',
    icon: Terminal,
  },
  {
    id: 'compare-latest-pdfs',
    title: 'Compare the two newest PDFs in Downloads',
    prompt: 'Compare the two newest PDFs in Downloads.',
    icon: Terminal,
  },
  {
    id: 'find-recent-contract-pdf',
    title: 'Find the contract or invoice PDF I downloaded recently',
    prompt: 'Find the contract or invoice PDF I downloaded recently.',
    icon: Terminal,
  },
  {
    id: 'find-latest-download',
    title: 'Find the file I downloaded most recently',
    prompt: 'Find the file I downloaded most recently.',
    icon: Terminal,
  },
  {
    id: 'largest-folder-on-laptop',
    title: 'Open the folder that is taking the most space',
    prompt: 'Find the folder that is taking the most space and open it.',
    icon: Terminal,
  },
  {
    id: 'make-the-text-on-my-laptop-larger',
    title: 'Make the text on my laptop larger',
    prompt: 'Make the text on my laptop larger.',
    icon: Terminal,
  },
  {
    id: 'which-apps-are-using-the-most-memory',
    title: 'Which apps are using the most memory right now?',
    prompt: 'Which apps are using the most memory right now?',
    icon: Terminal,
  },
  {
    id: 'which-apps-are-using-the-most-cpu',
    title: 'Which apps are using the most CPU right now?',
    prompt: 'Which apps are using the most CPU right now?',
    icon: Terminal,
  },
  {
    id: 'which-apps-are-using-my-network',
    title: 'Which apps are using my network right now?',
    prompt: 'Which apps are using my network right now?',
    icon: Terminal,
  },
  {
    id: 'what-is-keeping-my-laptop-awake',
    title: 'What is keeping my laptop awake?',
    prompt: 'What is keeping my laptop awake?',
    icon: Terminal,
  },
  {
    id: 'why-is-my-laptop-running-hot',
    title: 'Why is my laptop running hot?',
    prompt: 'Why is my laptop running hot?',
    icon: Terminal,
  },
];

const MYRA_AGENT_ID = 'myra-personalization';
const FOOD_SUGGESTIONS: readonly FoodSuggestionDefinition[] =
  SHARED_PERSONALIZATION_FOOD_SUGGESTIONS;

const EVENT_SUGGESTIONS: EventSuggestionDefinition[] = [
  {
    id: 'craft',
    category: 'Craft',
    title: 'Find craft events for me this weekend',
    prompt: 'Find craft events for me this weekend.',
  },
  {
    id: 'art',
    category: 'Art',
    title: 'Find art events for me this weekend',
    prompt: 'Find art events for me this weekend.',
  },
  {
    id: 'convention',
    category: 'Convention',
    title: 'Find conventions for me this weekend',
    prompt: 'Find conventions for me this weekend.',
  },
  {
    id: 'farmers-market',
    category: 'Farmers Market',
    title: 'Find farmers markets for me this weekend',
    prompt: 'Find farmers markets for me this weekend.',
  },
  {
    id: 'comedy',
    category: 'Comedy',
    title: 'Find comedy events for me this weekend',
    prompt: 'Find comedy events for me this weekend.',
  },
  {
    id: 'live-music',
    category: 'Live Music',
    title: 'Find live music events for me this weekend',
    prompt: 'Find live music events for me this weekend.',
  },
  {
    id: 'book',
    category: 'Book',
    title: 'Find book events for me this weekend',
    prompt: 'Find book events for me this weekend.',
  },
  {
    id: 'food-festival',
    category: 'Food Festival',
    title: 'Find food festivals for me this weekend',
    prompt: 'Find food festivals for me this weekend.',
  },
  {
    id: 'wine',
    category: 'Wine',
    title: 'Find wine events for me this weekend',
    prompt: 'Find wine events for me this weekend.',
  },
  {
    id: 'beer',
    category: 'Beer',
    title: 'Find beer events for me this weekend',
    prompt: 'Find beer events for me this weekend.',
  },
  {
    id: 'maker',
    category: 'Maker',
    title: 'Find maker events for me this weekend',
    prompt: 'Find maker events for me this weekend.',
  },
  {
    id: 'vintage',
    category: 'Vintage',
    title: 'Find vintage markets for me this weekend',
    prompt: 'Find vintage markets for me this weekend.',
  },
  {
    id: 'design',
    category: 'Design',
    title: 'Find design events for me this weekend',
    prompt: 'Find design events for me this weekend.',
  },
  {
    id: 'anime',
    category: 'Anime',
    title: 'Find anime events for me this weekend',
    prompt: 'Find anime events for me this weekend.',
  },
  {
    id: 'gaming',
    category: 'Gaming',
    title: 'Find gaming events for me this weekend',
    prompt: 'Find gaming events for me this weekend.',
  },
  {
    id: 'wellness',
    category: 'Wellness',
    title: 'Find wellness events for me this weekend',
    prompt: 'Find wellness events for me this weekend.',
  },
  {
    id: 'hiking',
    category: 'Hiking',
    title: 'Find hiking groups for me this weekend',
    prompt: 'Find hiking groups for me this weekend.',
  },
  {
    id: 'photography',
    category: 'Photography',
    title: 'Find photography events for me this weekend',
    prompt: 'Find photography events for me this weekend.',
  },
  {
    id: 'dance',
    category: 'Dance',
    title: 'Find dance events for me this weekend',
    prompt: 'Find dance events for me this weekend.',
  },
  {
    id: 'tech',
    category: 'Tech',
    title: 'Find tech events for me this weekend',
    prompt: 'Find tech events for me this weekend.',
  },
];

const PHOTO_SAMPLING_BASE_BACKOFF_MS = 30_000;
const PHOTO_SAMPLING_MAX_BACKOFF_MS = 10 * 60_000;
let photoSamplingConsecutiveFailures = 0;
let photoSamplingBackoffUntilMs = 0;

const toDomainFaviconUrl = (domain: string): string =>
  `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;

const YELP_ICON_URL = toDomainFaviconUrl('yelp.com');
const DOORDASH_ICON_URL = toDomainFaviconUrl('doordash.com');

export const SUGGESTION_CATEGORY_LABELS = [
  ...IMAGE_STYLES.map(item => item.label),
  ...MUSIC_STYLES.map(item => item.title),
  ...FOOD_SUGGESTIONS.map(item => item.category),
  ...EVENT_SUGGESTIONS.map(item => item.category),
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

  const personalizedTarget = Math.min(personalized.length, Math.max(1, Math.ceil(maxItems * 0.5)));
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

const injectPersonalizedTaskCadence = (
  baseItems: readonly AglitCardRailItem[],
  personalizedTaskItems: readonly AglitCardRailItem[],
  repeatInterval: number,
  maxItems: number
): AglitCardRailItem[] => {
  if (personalizedTaskItems.length === 0 || repeatInterval <= 0) {
    return baseItems.slice(0, maxItems);
  }

  const slottedTaskCount = Math.min(
    personalizedTaskItems.length,
    Math.floor(maxItems / repeatInterval)
  );
  if (slottedTaskCount <= 0) {
    return baseItems.slice(0, maxItems);
  }

  const result: AglitCardRailItem[] = [];
  let baseIndex = 0;
  let taskIndex = 0;

  for (let slot = 1; slot <= maxItems; slot += 1) {
    if (slot % repeatInterval === 0 && taskIndex < slottedTaskCount) {
      result.push(personalizedTaskItems[taskIndex]);
      taskIndex += 1;
      continue;
    }

    if (baseIndex < baseItems.length) {
      result.push(baseItems[baseIndex]);
      baseIndex += 1;
      continue;
    }

    if (taskIndex < slottedTaskCount) {
      result.push(personalizedTaskItems[taskIndex]);
      taskIndex += 1;
    }
  }

  const remaining = [...baseItems.slice(baseIndex), ...personalizedTaskItems.slice(taskIndex)];

  return uniqueBy([...result, ...remaining], item => item.id).slice(0, maxItems);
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

const appendBatchKey = (id: string, batchKey: string): string => `${id}-${batchKey}`;

const interleaveSuggestionBuckets = (
  buckets: ReadonlyArray<readonly AglitCardRailItem[]>
): AglitCardRailItem[] => {
  const result: AglitCardRailItem[] = [];
  const maxLength = Math.max(...buckets.map(bucket => bucket.length), 0);

  for (let index = 0; index < maxLength; index += 1) {
    for (const bucket of buckets) {
      const item = bucket[index];
      if (item) {
        result.push(item);
      }
    }
  }

  return result;
};

const normalizePrompt = (value: string | undefined): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized || undefined;
};

const GENERIC_PERSONALIZED_MUSIC_TITLE_PATTERNS = [
  /^suno-audio(?:\s*\(\d+\))?$/i,
  /^music-\d+$/i,
  /^track(?:\s*\d+)?$/i,
  /^generated song$/i,
];

const hasMeaningfulMusicTitle = (value: string | undefined): boolean => {
  const normalized = normalizePrompt(value);
  return Boolean(
    normalized &&
    !GENERIC_PERSONALIZED_MUSIC_TITLE_PATTERNS.some(pattern => pattern.test(normalized))
  );
};

const isStrongPersonalizedMusicItem = (
  item: NonNullable<HomePersonalization['music']>[number]
): boolean =>
  Boolean(
    normalizePrompt(item.spotifyTrackUrl) ||
    hasMeaningfulMusicTitle(item.title) ||
    normalizePrompt(item.prompt) ||
    normalizePrompt(item.artist) ||
    normalizePrompt(item.albumArtAssetUrl) ||
    normalizePrompt(item.albumArtUrl)
  );

const isStrongPersonalizedBackgroundItem = (
  item: NonNullable<HomePersonalization['backgrounds']>[number]
): boolean =>
  Boolean(
    normalizePrompt(item.prompt) ||
    normalizePrompt(item.locationLabel) ||
    normalizePrompt(item.specialEventLabel) ||
    normalizePrompt(item.originalPhotoAssetUrl) ||
    normalizePrompt(item.originalPhotoFilePath) ||
    item.source === 'generated' ||
    item.source === 'photo_edit' ||
    (normalizePrompt(item.provider) && normalizePrompt(item.provider)?.toLowerCase() !== 'local')
  );

const FALLBACK_PERSONALIZED_MUSIC_NAMES = [
  'Late Night Drive',
  'Fresh Start',
  'Cloud City',
  'Sunday Reset',
  'Neon Focus',
];

const BACKGROUND_STYLE_SIGNAL_PATTERN =
  /\b(anime|ghibli|cubist|picasso|graphic[- ]novel|comic|storybook|travel poster|paper[- ]cut|van[- ]gogh|watercolor|oil painting|pencil sketch|cyberpunk|neon|pixel[- ]art|cel[- ]shaded|caricature|poster|lantern|balloon|confetti|flower|flowers)\b/i;

const scorePersonalizedBackgroundItem = (
  item: NonNullable<HomePersonalization['backgrounds']>[number]
): number => {
  const provider = normalizePrompt(item.provider)?.toLowerCase();
  const toolName = normalizePrompt(item.toolName)?.toLowerCase();
  const imageGenProvider = normalizePrompt(item.imageGenProvider);
  const prompt = normalizePrompt(item.prompt);

  let score = 0;
  if (item.mediaType === 'video') {
    score += 14;
  }
  if (imageGenProvider) {
    score += 12;
  }
  if (provider && provider !== 'local') {
    score += 10;
  }
  if (toolName && toolName !== 'p1_file') {
    score += 8;
  }
  if (item.source === 'generated') {
    score += 6;
  }
  if (prompt && BACKGROUND_STYLE_SIGNAL_PATTERN.test(prompt)) {
    score += 5;
  }
  if (normalizePrompt(item.specialEventLabel)) {
    score += 2;
  }
  if (normalizePrompt(item.locationLabel)) {
    score += 1;
  }
  if (
    (!provider || provider === 'local') &&
    (!toolName || toolName === 'p1_file') &&
    !imageGenProvider
  ) {
    score -= 8;
  }
  return score;
};

const buildPersonalizedMusicName = (
  item: NonNullable<HomePersonalization['music']>[number],
  index: number
): string => {
  const normalizedTitle = normalizePrompt(item.title);
  if (hasMeaningfulMusicTitle(normalizedTitle)) {
    return normalizedTitle!;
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

const createImageRailItem = (
  photo: SampledLibraryPhoto,
  style: ImageStyleDefinition,
  index: number,
  batchKey: string
): AglitCardRailItem => ({
  id: appendBatchKey(`random-image-${style.id}-${index}`, batchKey),
  variant: 'image-pill',
  title: style.prompt,
  description: truncate(photo.caption || 'Random photo from your library'),
  imageUrl: photo.assetUrl,
  pillLocation: photo.locationLabel,
  eyebrow: style.label,
});

const createVideoRailItem = (
  photo: SampledLibraryPhoto,
  style: VideoStyleDefinition,
  index: number,
  batchKey: string,
  simple = false
): AglitCardRailItem => ({
  id: appendBatchKey(`random-video-${style.id}-${simple ? 'simple' : 'full'}-${index}`, batchKey),
  variant: 'image-pill',
  title: simple ? `Animate this photo as a ${style.label} video` : style.cardTitle,
  description: truncate(photo.caption || 'Random photo from your library'),
  imageUrl: photo.assetUrl,
  pillLocation: photo.locationLabel,
  eyebrow: `Video · ${style.label}`,
});

const withBackgroundAppendInstruction = (prompt: string): string =>
  `${prompt.trim()}\n\nRead the linked provider skill first. Prefer ChatGPT for the image, then fall back to Gemini, then Grok if the earlier provider is signed out, blocked, weak, or unavailable. After the final image is generated, immediately add that finished result to my app backgrounds.`;

const withVideoInstruction = (imageStylePrompt: string, videoMotionHint: string): string =>
  `Read the linked provider skill first. Use ChatGPT to transform the attached photo: ${imageStylePrompt} Fall back to Gemini then Grok if ChatGPT is unavailable. Then use Grok imagine with imagineType="video" and the styled image as the start image to animate the scene — ${videoMotionHint}. Download the finished video and add it to my app backgrounds.`;

const withSimpleVideoInstruction = (
  label: string,
  imageStylePrompt: string,
  videoMotionHint: string
): string =>
  `Animate this photo as a ${label} video. Use ChatGPT to transform the attached image: ${imageStylePrompt} Then use Grok imagine with imagineType="video" and the styled image as the start to animate it — ${videoMotionHint}. Download the video and add it to my backgrounds.`;

const buildPersonalizedBackgroundRemixPrompt = (
  background: NonNullable<HomePersonalization['backgrounds']>[number]
): string => {
  const prompt = normalizePrompt(background.prompt);
  const location = normalizePrompt(background.locationLabel);
  const specialEvent = normalizePrompt(background.specialEventLabel);

  return withBackgroundAppendInstruction(
    [
      'Change this attached image to a new random art style.',
      'Use the attached image as the source and preserve the main subject and composition unless cleanup is needed.',
      'Make the new style clearly different from the current look and avoid generic wallpaper output.',
      prompt ? `Current background prompt: ${prompt}.` : null,
      location ? `Location/context: ${location}.` : null,
      specialEvent ? `Event/context: ${specialEvent}.` : null,
    ]
      .filter(Boolean)
      .join(' ')
  );
};

const buildPersonalizedBackgroundAttachment = (
  background: NonNullable<HomePersonalization['backgrounds']>[number]
): SampledLibraryPhoto | null => {
  const originalPhotoFilePath = normalizePrompt(background.originalPhotoFilePath);
  const originalPhotoAssetUrl = normalizePrompt(background.originalPhotoAssetUrl);
  const generatedFilePath = normalizePrompt(background.filePath);
  const generatedAssetUrl = normalizePrompt(background.assetUrl);

  const attachmentFilePath =
    originalPhotoFilePath || generatedFilePath || originalPhotoAssetUrl || generatedAssetUrl;
  const attachmentAssetUrl =
    originalPhotoAssetUrl || originalPhotoFilePath || generatedAssetUrl || generatedFilePath;
  const fallbackAssetUrl =
    attachmentAssetUrl === originalPhotoAssetUrl || attachmentAssetUrl === originalPhotoFilePath
      ? generatedAssetUrl || generatedFilePath
      : undefined;

  if (!attachmentAssetUrl || !attachmentFilePath) {
    return null;
  }

  return {
    filePath: attachmentFilePath,
    assetUrl: attachmentAssetUrl,
    ...(fallbackAssetUrl ? { fallbackAssetUrl } : {}),
    locationLabel: normalizePrompt(background.locationLabel),
    caption:
      normalizePrompt(background.prompt) ||
      normalizePrompt(background.specialEventLabel) ||
      'Personalized background source image',
  };
};

const withSingingRecordingInstruction = (prompt: string): string =>
  `Read the linked music-provider skill first. Call p1_system action="start_audio_recording" first. Immediately create or keep unresolved todos that explicitly cover waiting for me to say "stop recording", ending the recording, generating the song, and saving the result. Then call p1_system action="request_clarification" to ask me to perform/play the audio now and say "stop recording" when done. After that, call p1_system action="wait_for_message" so the session waits for my actual reply. Do not use action buttons for this stop-recording step. Do not call p1_system action="end_audio_recording" until I actually reply "stop recording". Never infer that I am done from silence, elapsed time, or a guess. Once I actually stop, call p1_system action="end_audio_recording", use that captured clip as the source audio, try Suno first, and if Suno cannot produce a finalized downloadable song, fall back to Udio and then Tad AI until one provider succeeds. Then ${prompt.trim()}`;

const withFoodProviderInstruction = (prompt: string, mode: 'yelp' | 'doordash'): string =>
  mode === 'yelp'
    ? `Read the linked Yelp skill first, keep the work on Yelp, and rank the strongest real nearby restaurant options with dish evidence before suggesting anything. ${prompt.trim()}`
    : `Read the linked Yelp and DoorDash skills first. Use Yelp to narrow the restaurant choice, then use DoorDash only for a setup-only cart or checklist. Never place an order or claim cart success unless real items were actually added. ${prompt.trim()}`;

const createMusicRailItem = (
  style: MusicStyleDefinition,
  variant: ResolvedMusicVariant,
  index: number,
  batchKey: string
): AglitCardRailItem => ({
  id: appendBatchKey(`random-music-${style.id}-${variant.id}-${index}`, batchKey),
  variant: 'music-wave',
  title: variant.title,
  description: undefined,
  waveformBars: createWaveformBars(style.id),
  icon: Music4,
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
): AglitCardRailItem => ({
  id: appendBatchKey(`utility-task-${task.id}-${index}`, batchKey),
  variant: task.domain || task.icon === Terminal ? 'news-tile' : 'default',
  title: task.title,
  description: undefined,
  thumbUrl: task.domain ? toDomainFaviconUrl(task.domain) : undefined,
  icon: task.icon || Newspaper,
  compact: true,
});

const createFoodRailItem = (
  id: string,
  title: string,
  description: string,
  imageUrl: string,
  index: number,
  batchKey: string
): AglitCardRailItem => ({
  id: appendBatchKey(`food-task-${id}-${index}`, batchKey),
  variant: 'default',
  title,
  description,
  thumbUrl: imageUrl,
  icon: UtensilsCrossed,
  compact: true,
});

const createEventRailItem = (
  id: string,
  title: string,
  description: string,
  index: number,
  batchKey: string
): AglitCardRailItem => ({
  id: appendBatchKey(`event-task-${id}-${index}`, batchKey),
  variant: 'default',
  title,
  description,
  icon: CalendarDays,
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
export const DEFAULT_VIDEO_TASK_TEXT = VIDEO_STYLES.slice(0, 4).map(item =>
  withVideoInstruction(item.imageStylePrompt, item.videoMotionHint)
);
export const DEFAULT_MUSIC_TASK_TEXT = MUSIC_STYLES.slice(0, 3).flatMap(item =>
  item.variants.map(variant => resolveMusicVariant(variant, UTILITY_TASKS[0]).prompt)
);
export const NEWS_SOURCE_TASK_TEXT = UTILITY_TASKS.map(item => item.prompt);
export const TERMINAL_TASK_TEXT = TERMINAL_UTILITY_TASKS.map(item => item.prompt);

const asNonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const toLikelyFileUri = (value: string): string | null => {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (/^file:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('/session-assets/')) {
    return null;
  }
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return `file:///${trimmed.replace(/\\/g, '/')}`;
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\\\')) {
    return `file://${trimmed}`;
  }
  return null;
};

const toSampledLibraryPhoto = (value: unknown): SampledLibraryPhoto | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const filePath = asNonEmptyString(record.filePath) ?? asNonEmptyString(record.file_path);
  if (!filePath) {
    return null;
  }

  const explicitAssetUrl =
    asNonEmptyString(record.assetUrl) ??
    asNonEmptyString(record.asset_url) ??
    asNonEmptyString(record.thumbnailAssetUrl) ??
    asNonEmptyString(record.thumbnail_asset_url);
  const assetUrl = explicitAssetUrl ?? toLikelyFileUri(filePath) ?? filePath;
  const fallbackAssetUrl =
    explicitAssetUrl && explicitAssetUrl !== filePath
      ? (toLikelyFileUri(filePath) ?? filePath)
      : undefined;

  const location = asNonEmptyString(record.location);
  const locationLabel =
    asNonEmptyString(record.locationLabel) ?? asNonEmptyString(record.location_label) ?? location;
  const caption = asNonEmptyString(record.caption);

  return {
    filePath,
    assetUrl,
    ...(fallbackAssetUrl ? { fallbackAssetUrl } : {}),
    ...(location ? { location } : {}),
    ...(locationLabel ? { locationLabel } : {}),
    ...(caption ? { caption } : {}),
  };
};

const extractPhotoCandidatesFromToolData = (value: unknown): unknown[] => {
  if (Array.isArray(value)) {
    return value;
  }
  if (!value || typeof value !== 'object') {
    return [];
  }

  const record = value as Record<string, unknown>;
  if (Array.isArray(record.photos)) {
    return record.photos;
  }

  const nestedData = record.data;
  if (
    nestedData &&
    typeof nestedData === 'object' &&
    Array.isArray((nestedData as Record<string, unknown>).photos)
  ) {
    return (nestedData as Record<string, unknown>).photos as unknown[];
  }

  const nestedResult = record.result;
  if (
    nestedResult &&
    typeof nestedResult === 'object' &&
    Array.isArray((nestedResult as Record<string, unknown>).photos)
  ) {
    return (nestedResult as Record<string, unknown>).photos as unknown[];
  }

  if (
    nestedResult &&
    typeof nestedResult === 'object' &&
    (nestedResult as Record<string, unknown>).data &&
    typeof (nestedResult as Record<string, unknown>).data === 'object' &&
    Array.isArray(
      ((nestedResult as Record<string, unknown>).data as Record<string, unknown>).photos
    )
  ) {
    return ((nestedResult as Record<string, unknown>).data as Record<string, unknown>)
      .photos as unknown[];
  }

  return [];
};

export async function sampleLibraryPhotos(count = 5): Promise<SampledLibraryPhoto[]> {
  const safeCount = Math.max(1, Math.min(Number(count) || 5, 20));
  const now = Date.now();
  if (photoSamplingBackoffUntilMs > now) {
    return [];
  }

  const mapCandidates = (value: unknown, source: string): SampledLibraryPhoto[] => {
    const candidates = extractPhotoCandidatesFromToolData(value);
    const mapped = candidates
      .map(candidate => toSampledLibraryPhoto(candidate))
      .filter((photo): photo is SampledLibraryPhoto => Boolean(photo))
      .slice(0, safeCount);

    if (candidates.length > 0 && mapped.length === 0) {
      const firstCandidate =
        candidates[0] && typeof candidates[0] === 'object'
          ? (candidates[0] as Record<string, unknown>)
          : null;
      console.warn('[newChatSuggestions] Sampled photo candidates were unusable:', {
        source,
        candidateCount: candidates.length,
        firstCandidateKeys: firstCandidate ? Object.keys(firstCandidate) : [],
      });
    }

    return mapped;
  };

  const markSamplingFailure = (): void => {
    photoSamplingConsecutiveFailures += 1;
    const backoffMs = Math.min(
      PHOTO_SAMPLING_BASE_BACKOFF_MS * 2 ** Math.max(0, photoSamplingConsecutiveFailures - 1),
      PHOTO_SAMPLING_MAX_BACKOFF_MS
    );
    photoSamplingBackoffUntilMs = Date.now() + backoffMs;
  };

  const markSamplingSuccess = (): void => {
    photoSamplingConsecutiveFailures = 0;
    photoSamplingBackoffUntilMs = 0;
  };

  try {
    const thumbnailResult = await executeTool({
      toolName: 'p1_photos',
      args: {
        action: 'get_random_photos_thumbnails',
        limit: safeCount,
      },
      x_aglit_ai_tool_reason:
        'New chat: sample random user photos for suggestion rails with slight recency preference.',
      userHidden: true,
      hiddenFromConversation: true,
    });

    if (thumbnailResult.success) {
      const sampled = mapCandidates(thumbnailResult.data, 'get_random_photos_thumbnails');
      if (sampled.length > 0) {
        markSamplingSuccess();
        return sampled;
      }
    } else if (
      typeof thumbnailResult.error === 'string' &&
      thumbnailResult.error.trim().length > 0
    ) {
      console.warn(
        '[newChatSuggestions] p1_photos get_random_photos_thumbnails failed:',
        thumbnailResult.error
      );
    }

    const result = await executeTool({
      toolName: 'p1_photos',
      args: {
        action: 'get_random_photos',
        limit: safeCount,
        include_asset_url: true,
        asset_mode: 'full',
        discovery_max_directories: 180,
        discovery_max_candidates: 96,
      },
      x_aglit_ai_tool_reason:
        'New chat: sample random user photos for suggestion rails with slight recency preference.',
      userHidden: true,
      hiddenFromConversation: true,
    });

    if (result.success) {
      const sampled = mapCandidates(result.data, 'get_random_photos');
      if (sampled.length > 0) {
        markSamplingSuccess();
        return sampled;
      }
      markSamplingFailure();
      return sampled;
    }

    if (typeof result.error === 'string' && result.error.trim().length > 0) {
      console.warn('[newChatSuggestions] p1_photos get_random_photos failed:', result.error);
    }
    markSamplingFailure();
  } catch (error) {
    console.warn('[newChatSuggestions] p1_photos get_random_photos threw:', error);
    markSamplingFailure();
  }

  return [];
}

export function buildRandomSuggestionRailItems(
  options: SuggestionBuilderOptions,
  onSelect: (selection: SuggestionSelection) => void,
  batchKey = 'default'
): AglitCardRailItem[] {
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
  const allPhotos = shuffle(
    uniqueBy(options.photos, photo => photo.filePath || photo.assetUrl)
  ).slice(0, 5);
  // Partition photos: first half for image styling, second half for video — no overlap
  const imagePhotoCount = Math.min(3, Math.ceil(allPhotos.length * 0.6));
  const imagePhotos = allPhotos.slice(0, imagePhotoCount);
  const videoPhotos = allPhotos.slice(imagePhotoCount, imagePhotoCount + 2);
  const photos = imagePhotos; // kept for downstream references that expect `photos`
  const imageStyles = shuffle(IMAGE_STYLES).slice(0, Math.min(4, imagePhotos.length));
  const videoStyles = shuffle(VIDEO_STYLES).slice(0, Math.min(2, videoPhotos.length));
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
  const terminalTasks = uniqueBy(shuffle(TERMINAL_UTILITY_TASKS), task => task.id).slice(0, 2);
  const doordashFoodTasks = uniqueBy(shuffle(FOOD_SUGGESTIONS), task => task.id).slice(0, 2);
  const yelpFoodTasks = uniqueBy(
    shuffle(
      FOOD_SUGGESTIONS.filter(task => !doordashFoodTasks.some(selected => selected.id === task.id))
    ),
    task => task.id
  ).slice(0, 2);
  const eventTasks = uniqueBy(shuffle(EVENT_SUGGESTIONS), task => task.id).slice(0, 1);

  const imageItems = photos.map((photo, index) => {
    const style = imageStyles[index] ?? IMAGE_STYLES[index % IMAGE_STYLES.length];
    return {
      ...createImageRailItem(photo, style, index, batchKey),
      onClick: () =>
        onSelect({
          message: withBackgroundAppendInstruction(style.prompt),
          photo,
          targetAgentId: MYRA_AGENT_ID,
        }),
    };
  });
  const videoItems = videoPhotos.slice(0, videoStyles.length).map((photo, index) => {
    const style = videoStyles[index] ?? VIDEO_STYLES[index % VIDEO_STYLES.length];
    // Alternate: even index = simple "Animate as X" prompt, odd = fuller two-step description
    const simple = index % 2 === 0;
    return {
      ...createVideoRailItem(photo, style, index, batchKey, simple),
      onClick: () =>
        onSelect({
          message: simple
            ? withSimpleVideoInstruction(style.label, style.imageStylePrompt, style.videoMotionHint)
            : withVideoInstruction(style.imageStylePrompt, style.videoMotionHint),
          photo,
          targetAgentId: MYRA_AGENT_ID,
        }),
    };
  });
  const musicItems = musicVariants.map(({ style, variant }, index) => ({
    ...createMusicRailItem(style, variant, index, batchKey),
    onClick: () =>
      onSelect({
        message: variant.id.includes('listen')
          ? withSingingRecordingInstruction(variant.prompt)
          : variant.prompt,
        targetAgentId: MYRA_AGENT_ID,
      }),
  }));
  const homeTaskItems = prioritizedTaskItems.map(item => ({
    ...item,
    compact: true,
  }));
  const foodItems = doordashFoodTasks
    .map((task, index) => ({
      ...createFoodRailItem(
        `${task.id}-doordash`,
        task.doordashTitle,
        'DoorDash setup-only cart suggestion',
        DOORDASH_ICON_URL,
        index,
        batchKey
      ),
      onClick: () =>
        onSelect({
          message: withFoodProviderInstruction(task.doordashPrompt, 'doordash'),
          targetAgentId: MYRA_AGENT_ID,
        }),
    }))
    .concat(
      yelpFoodTasks.map((task, index) => ({
        ...createFoodRailItem(
          `${task.id}-yelp`,
          task.yelpTitle,
          'Yelp ranking and review search',
          YELP_ICON_URL,
          index + doordashFoodTasks.length,
          batchKey
        ),
        onClick: () =>
          onSelect({
            message: withFoodProviderInstruction(task.yelpPrompt, 'yelp'),
            targetAgentId: MYRA_AGENT_ID,
          }),
      }))
    );
  const eventItems = eventTasks.map((task, index) => ({
    ...createEventRailItem(task.id, task.title, 'Weekend event discovery', index, batchKey),
    onClick: () =>
      onSelect({
        message: task.prompt,
        targetAgentId: MYRA_AGENT_ID,
      }),
  }));
  const sourceSuggestionItems = shuffle([...foodItems, ...eventItems]).slice(0, 4);
  const terminalSuggestionItems = terminalTasks.map((task, index) => ({
    ...createUtilityRailItem(task, index, batchKey),
    onClick: () =>
      onSelect({
        message: task.prompt,
      }),
  }));
  const utilitySuggestionItems = shuffle(
    withMessageHandlers(homeTaskItems, onSelect).concat(terminalSuggestionItems)
  ).slice(0, 3);
  const primaryImageItems = imageItems.slice(0, 3);
  const reserveImageItems = imageItems.slice(3);
  const primaryMusicItems = musicItems.slice(0, 3);
  const reserveMusicItems = musicItems.slice(3);

  return uniqueBy(
    interleaveSuggestionBuckets([
      primaryImageItems,
      videoItems,
      primaryMusicItems,
      sourceSuggestionItems,
      utilitySuggestionItems,
      reserveImageItems,
      reserveMusicItems,
    ]),
    item => item.id
  );
}

export function buildPersonalizedSuggestionRailItems(
  options: PersonalizedSuggestionBuilderOptions,
  onSelect: (selection: SuggestionSelection) => void,
  batchKey = 'default'
): AglitCardRailItem[] {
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
    .map<AglitCardRailItem | null>((item, index) => {
      const musicName = buildPersonalizedMusicName(item, index);
      const audioUrl =
        normalizePrompt(item.assetUrl) ||
        normalizePrompt(item.filePath) ||
        normalizePrompt(item.originalAudioAssetUrl) ||
        normalizePrompt(item.originalAudioFilePath);
      if (!audioUrl) {
        return null;
      }
      const albumArtUrl =
        normalizePrompt(item.albumArtAssetUrl) || normalizePrompt(item.albumArtUrl) || undefined;
      const prompt = normalizePrompt(item.prompt);
      const artist = normalizePrompt(item.artist);
      const ctaTitle = `Play "${musicName}", a song I wrote for you`;
      return {
        id: appendBatchKey(`personalized-music-${index}`, batchKey),
        variant: 'music-wave' as const,
        title: ctaTitle,
        description: truncate(artist || prompt || 'Personalized Glint music'),
        imageUrl: albumArtUrl,
        waveformBars: createWaveformBars(musicName),
        compact: true,
        isPersonalized: true,
        icon: Sparkles,
        musicPreview: {
          title: musicName,
          prompt,
          artist,
          audioUrl,
          albumArtUrl,
        },
      };
    })
    .filter((item): item is AglitCardRailItem => item !== null);

  const rankedBackgrounds = uniqueBy(options.personalization?.backgrounds ?? [], item =>
    [normalizePrompt(item.assetUrl), normalizePrompt(item.filePath)].filter(Boolean).join('::')
  )
    .filter(
      item =>
        Boolean(
          normalizePrompt(
            item.mediaType === 'video' ? item.thumbnailAssetUrl || item.assetUrl : item.assetUrl
          )
        ) &&
        item.mediaType !== 'video' &&
        isStrongPersonalizedBackgroundItem(item)
    )
    .sort(
      (left, right) =>
        scorePersonalizedBackgroundItem(right) - scorePersonalizedBackgroundItem(left)
    );
  const backgroundSelectionPool = rankedBackgrounds.slice(
    0,
    Math.max(4, Math.min(PERSONALIZED_BACKGROUND_SAMPLE_POOL_LIMIT, rankedBackgrounds.length))
  );
  const backgroundItems = shuffle(backgroundSelectionPool)
    .slice(0, 4)
    .map((item, index) => {
      const attachmentPhoto = buildPersonalizedBackgroundAttachment(item);
      return {
        id: appendBatchKey(`personalized-background-${index}`, batchKey),
        variant: 'image-pill' as const,
        title: buildBackgroundCardTitle(item.prompt, item.locationLabel),
        description: truncate(
          normalizePrompt(item.locationLabel) ||
            normalizePrompt(item.specialEventLabel) ||
            normalizePrompt(item.provider) ||
            'Personalized Glint background'
        ),
        imageUrl: item.assetUrl,
        pillLocation: item.locationLabel,
        compact: true,
        isPersonalized: true,
        icon: Sparkles,
        onClick: () =>
          onSelect({
            message: buildPersonalizedBackgroundRemixPrompt(item),
            ...(attachmentPhoto ? { photo: attachmentPhoto } : {}),
            targetAgentId: MYRA_AGENT_ID,
          }),
      };
    });

  return uniqueBy([...musicItems, ...backgroundItems], item => item.id);
}

const buildPersonalizedTaskRailItems = (
  options: PersonalizedSuggestionBuilderOptions,
  onSelect: (selection: SuggestionSelection) => void,
  batchKey = 'default'
): AglitCardRailItem[] =>
  withMessageHandlers(
    uniqueBy(options.taskItems, item => item.id)
      .filter(item => item.isPersonalized === true)
      .slice(0, PERSONALIZED_TASK_BATCH_LIMIT)
      .map(item => ({
        ...item,
        id: appendBatchKey(item.id, batchKey),
        eyebrow: item.eyebrow,
        icon: item.icon || Sparkles,
      })),
    onSelect
  );

export function buildSuggestionFeedBatch(
  options: SuggestionFeedBatchOptions,
  onSelect: (selection: SuggestionSelection) => void
): AglitCardRailItem[] {
  const personalizedTaskItems = shuffle(
    buildPersonalizedTaskRailItems(
      {
        personalization: options.personalization,
        taskItems: options.taskItems,
      },
      onSelect,
      `${options.batchKey}-personalized-tasks`
    )
  );

  const baseItems = mergeSuggestionStreams(
    buildPersonalizedSuggestionRailItems(
      {
        personalization: options.personalization,
        taskItems: options.taskItems,
      },
      onSelect,
      `${options.batchKey}-personalized-media`
    ),
    buildRandomSuggestionRailItems(
      {
        photos: options.photos,
        taskItems: options.taskItems,
      },
      onSelect,
      `${options.batchKey}-random`
    ),
    12
  );

  return injectPersonalizedTaskCadence(
    baseItems,
    personalizedTaskItems,
    PERSONALIZED_TASK_REPEAT_INTERVAL,
    12
  );
}
