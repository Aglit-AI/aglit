import type { AglitCardRailItem } from '@/components/aglit/AglitCardRail';
import type { HomePersonalization } from '@aglit-ai/types';
import { CalendarDays, Music4, Newspaper, Sparkles, Terminal, UtensilsCrossed } from 'lucide-react';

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

type SuggestionFeedBatchOptions = {
  batchKey: string;
  personalization: HomePersonalization | null;
  photos: SampledLibraryPhoto[];
  taskItems: AglitCardRailItem[];
};

const PERSONALIZED_TASK_BATCH_LIMIT = 10;
const PERSONALIZED_TASK_REPEAT_INTERVAL = 5;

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

const FOOD_SUGGESTIONS: FoodSuggestionDefinition[] = [
  {
    id: 'boba',
    category: 'Boba',
    doordashTitle: 'Find the best boba near me and add a milk tea to my cart',
    doordashPrompt:
      'Find me the best boba near me and add a milk tea to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best boba near me on Yelp',
    yelpPrompt: 'Find the best boba near me on Yelp and show me the top-reviewed spots.',
  },
  {
    id: 'coffee',
    category: 'Coffee',
    doordashTitle: 'Find the best coffee near me and add a vanilla latte to my cart',
    doordashPrompt:
      'Find me the best coffee near me and add a vanilla latte to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best coffee near me on Yelp',
    yelpPrompt: 'Find the best coffee near me on Yelp and rank the strongest spots.',
  },
  {
    id: 'sushi',
    category: 'Sushi',
    doordashTitle: 'Find the best sushi near me and add a spicy tuna roll to my cart',
    doordashPrompt:
      'Find me the best sushi near me and add a spicy tuna roll to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best sushi near me on Yelp',
    yelpPrompt: 'Find the best sushi near me on Yelp and show me the best-reviewed rolls.',
  },
  {
    id: 'ramen',
    category: 'Ramen',
    doordashTitle: 'Find the best ramen near me and add a tonkotsu ramen to my cart',
    doordashPrompt:
      'Find me the best ramen near me and add a tonkotsu ramen to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best ramen near me on Yelp',
    yelpPrompt: 'Find the best ramen near me on Yelp and rank the top bowls.',
  },
  {
    id: 'tacos',
    category: 'Tacos',
    doordashTitle: 'Find the best tacos near me and add birria tacos to my cart',
    doordashPrompt:
      'Find me the best tacos near me and add birria tacos to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best tacos near me on Yelp',
    yelpPrompt: 'Find the best tacos near me on Yelp and show the top taco spots.',
  },
  {
    id: 'pizza',
    category: 'Pizza',
    doordashTitle: 'Find the best pizza near me and add a pepperoni slice to my cart',
    doordashPrompt:
      'Find me the best pizza near me and add a pepperoni slice to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best pizza near me on Yelp',
    yelpPrompt: 'Find the best pizza near me on Yelp and rank the most popular spots.',
  },
  {
    id: 'burgers',
    category: 'Burgers',
    doordashTitle: 'Find the best burgers near me and add a cheeseburger to my cart',
    doordashPrompt:
      'Find me the best burgers near me and add a cheeseburger to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best burgers near me on Yelp',
    yelpPrompt: 'Find the best burgers near me on Yelp and show the highest-rated picks.',
  },
  {
    id: 'fried-chicken',
    category: 'Fried Chicken',
    doordashTitle:
      'Find the best fried chicken near me and add a spicy chicken sandwich to my cart',
    doordashPrompt:
      'Find me the best fried chicken near me and add a spicy chicken sandwich to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best fried chicken near me on Yelp',
    yelpPrompt: 'Find the best fried chicken near me on Yelp and rank the crispy favorites.',
  },
  {
    id: 'pho',
    category: 'Pho',
    doordashTitle: 'Find the best pho near me and add a brisket pho to my cart',
    doordashPrompt:
      'Find me the best pho near me and add a brisket pho to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best pho near me on Yelp',
    yelpPrompt: 'Find the best pho near me on Yelp and show me the top bowls.',
  },
  {
    id: 'poke',
    category: 'Poke',
    doordashTitle: 'Find the best poke near me and add a spicy tuna bowl to my cart',
    doordashPrompt:
      'Find me the best poke near me and add a spicy tuna bowl to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best poke near me on Yelp',
    yelpPrompt: 'Find the best poke near me on Yelp and rank the best bowls.',
  },
  {
    id: 'dumplings',
    category: 'Dumplings',
    doordashTitle: 'Find the best dumplings near me and add pork dumplings to my cart',
    doordashPrompt:
      'Find me the best dumplings near me and add pork dumplings to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best dumplings near me on Yelp',
    yelpPrompt: 'Find the best dumplings near me on Yelp and show me the most popular spots.',
  },
  {
    id: 'shawarma',
    category: 'Mediterranean',
    doordashTitle:
      'Find the best Mediterranean food near me and add a chicken shawarma plate to my cart',
    doordashPrompt:
      'Find me the best Mediterranean food near me and add a chicken shawarma plate to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best Mediterranean food near me on Yelp',
    yelpPrompt: 'Find the best Mediterranean food near me on Yelp and rank the strongest places.',
  },
  {
    id: 'indian',
    category: 'Indian',
    doordashTitle: 'Find the best Indian food near me and add chicken tikka masala to my cart',
    doordashPrompt:
      'Find me the best Indian food near me and add chicken tikka masala to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best Indian food near me on Yelp',
    yelpPrompt: 'Find the best Indian food near me on Yelp and show the best-reviewed dishes.',
  },
  {
    id: 'thai',
    category: 'Thai',
    doordashTitle: 'Find the best Thai food near me and add pad thai to my cart',
    doordashPrompt:
      'Find me the best Thai food near me and add pad thai to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best Thai food near me on Yelp',
    yelpPrompt: 'Find the best Thai food near me on Yelp and rank the top places.',
  },
  {
    id: 'korean',
    category: 'Korean',
    doordashTitle: 'Find the best Korean food near me and add a bulgogi bowl to my cart',
    doordashPrompt:
      'Find me the best Korean food near me and add a bulgogi bowl to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best Korean food near me on Yelp',
    yelpPrompt: 'Find the best Korean food near me on Yelp and show me the best-reviewed spots.',
  },
  {
    id: 'bbq',
    category: 'BBQ',
    doordashTitle: 'Find the best BBQ near me and add a brisket plate to my cart',
    doordashPrompt:
      'Find me the best BBQ near me and add a brisket plate to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best BBQ near me on Yelp',
    yelpPrompt: 'Find the best BBQ near me on Yelp and rank the top smokehouses.',
  },
  {
    id: 'sandwiches',
    category: 'Sandwiches',
    doordashTitle: 'Find the best sandwiches near me and add an Italian sub to my cart',
    doordashPrompt:
      'Find me the best sandwiches near me and add an Italian sub to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best sandwiches near me on Yelp',
    yelpPrompt: 'Find the best sandwiches near me on Yelp and show the strongest delis.',
  },
  {
    id: 'donuts',
    category: 'Donuts',
    doordashTitle: 'Find the best donuts near me and add a maple bar to my cart',
    doordashPrompt:
      'Find me the best donuts near me and add a maple bar to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best donuts near me on Yelp',
    yelpPrompt: 'Find the best donuts near me on Yelp and rank the best bakeries.',
  },
  {
    id: 'ice-cream',
    category: 'Ice Cream',
    doordashTitle: 'Find the best ice cream near me and add cookies and cream to my cart',
    doordashPrompt:
      'Find me the best ice cream near me and add cookies and cream to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best ice cream near me on Yelp',
    yelpPrompt: 'Find the best ice cream near me on Yelp and show me the top dessert spots.',
  },
  {
    id: 'matcha',
    category: 'Matcha',
    doordashTitle: 'Find the best matcha near me and add an iced matcha latte to my cart',
    doordashPrompt:
      'Find me the best matcha near me and add an iced matcha latte to my cart. Keep it setup-only and do not place the order.',
    yelpTitle: 'Find the best matcha near me on Yelp',
    yelpPrompt: 'Find the best matcha near me on Yelp and rank the best cafes.',
  },
];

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
export const DEFAULT_MUSIC_TASK_TEXT = MUSIC_STYLES.slice(0, 3).flatMap(item =>
  item.variants.map(variant => resolveMusicVariant(variant, UTILITY_TASKS[0]).prompt)
);
export const NEWS_SOURCE_TASK_TEXT = UTILITY_TASKS.map(item => item.prompt);
export const TERMINAL_TASK_TEXT = TERMINAL_UTILITY_TASKS.map(item => item.prompt);

export async function sampleLibraryPhotos(count = 5): Promise<SampledLibraryPhoto[]> {
  const response = await window.electronAPI?.invoke?.('new-chat:sample-photo-library', { count });
  if (!response || response.success !== true || !Array.isArray(response.items)) {
    return [];
  }
  return response.items as SampledLibraryPhoto[];
}

export function buildRandomSuggestionRailItems(
  options: SuggestionBuilderOptions,
  onSelect: (selection: SuggestionSelection) => void,
  batchKey = 'default'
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
  const imageStyles = shuffle(IMAGE_STYLES).slice(0, Math.min(4, photos.length));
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
      onClick: () => onSelect({ message: style.prompt, photo, enableAutopilot: true }),
    };
  });
  const musicItems = musicVariants.map(({ style, variant }, index) => ({
    ...createMusicRailItem(style, variant, index, batchKey),
    onClick: () =>
      onSelect({
        message: variant.prompt,
        enableAutopilot: true,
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
          message: task.doordashPrompt,
          enableAutopilot: true,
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
            message: task.yelpPrompt,
            enableAutopilot: true,
          }),
      }))
    );
  const eventItems = eventTasks.map((task, index) => ({
    ...createEventRailItem(task.id, task.title, 'Weekend event discovery', index, batchKey),
    onClick: () =>
      onSelect({
        message: task.prompt,
        enableAutopilot: true,
      }),
  }));
  const sourceSuggestionItems = shuffle([...foodItems, ...eventItems]).slice(0, 4);
  const terminalSuggestionItems = terminalTasks.map((task, index) => ({
    ...createUtilityRailItem(task, index, batchKey),
    onClick: () =>
      onSelect({
        message: task.prompt,
        enableAutopilot: true,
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
    .map((item, index) => {
      const musicName = buildPersonalizedMusicName(item, index);
      const audioUrl = normalizePrompt(item.assetUrl) || normalizePrompt(item.filePath);
      const albumArtUrl =
        normalizePrompt(item.albumArtAssetUrl) || normalizePrompt(item.albumArtUrl) || undefined;
      const prompt = normalizePrompt(item.prompt);
      const artist = normalizePrompt(item.artist);
      const ctaTitle = `Play "${musicName}", a song I wrote for you`;
      return {
        id: appendBatchKey(`personalized-music-${index}`, batchKey),
        variant: 'music-wave' as const,
        title: ctaTitle,
        description: truncate(artist || prompt || 'Open personalized music'),
        imageUrl: albumArtUrl,
        waveformBars: createWaveformBars(musicName),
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
      };
    });

  const backgroundItems = uniqueBy(options.personalization?.backgrounds ?? [], item =>
    [normalizePrompt(item.assetUrl), normalizePrompt(item.filePath)].filter(Boolean).join('::')
  )
    .filter(
      item => Boolean(normalizePrompt(item.assetUrl)) && isStrongPersonalizedBackgroundItem(item)
    )
    .slice(0, 4)
    .map((item, index) => ({
      id: appendBatchKey(`personalized-background-${index}`, batchKey),
      variant: 'image-pill' as const,
      title: buildBackgroundCardTitle(item.prompt, item.locationLabel),
      description: truncate(
        normalizePrompt(item.locationLabel) ||
          normalizePrompt(item.specialEventLabel) ||
          normalizePrompt(item.provider) ||
          'From your personalized background pack'
      ),
      imageUrl: item.assetUrl,
      pillLocation: item.locationLabel,
      compact: true,
      isPersonalized: true,
      icon: Sparkles,
      onClick: () =>
        onSelect({
          message:
            'Use one of my best real photos and create a striking cinematic background remix that feels personal, high-quality, and surprising. Avoid generic wallpaper output.',
          enableAutopilot: true,
        }),
    }));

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
