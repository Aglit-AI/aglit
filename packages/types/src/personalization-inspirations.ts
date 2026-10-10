export type SharedImageStyleInspiration = {
  id: string;
  label: string;
  prompt: string;
};

export type SharedMusicStyleVariantInspiration = {
  id: string;
  title: string;
  prompt: string;
};

export type SharedMusicStyleInspiration = {
  id: string;
  title: string;
  variants: SharedMusicStyleVariantInspiration[];
};

export type SharedNewsProviderInspiration = {
  id: string;
  title: string;
  domain: string;
};

export type SharedFoodSuggestionInspiration = {
  id: string;
  category: string;
  doordashTitle: string;
  doordashPrompt: string;
  yelpTitle: string;
  yelpPrompt: string;
};

const RANDOM_ART_STYLE_REMIX_SUFFIX =
  'Make the final image unmistakably different from the original with a dramatic art-style shift, and blend in a random secondary art-style influence while keeping the subject recognizable.';

const withRandomArtStyleRemix = (prompt: string): string =>
  `${prompt} ${RANDOM_ART_STYLE_REMIX_SUFFIX}`;

export const SHARED_PERSONALIZATION_IMAGE_STYLES: readonly SharedImageStyleInspiration[] = [
  {
    id: 'ghibli',
    label: 'Studio Ghibli',
    prompt: withRandomArtStyleRemix('Turn this photo into a Studio Ghibli scene.'),
  },
  {
    id: 'picasso',
    label: 'Picasso Cubist',
    prompt: withRandomArtStyleRemix('Reimagine this photo as a playful Picasso portrait.'),
  },
  {
    id: 'pokemon',
    label: 'Pokemon Card',
    prompt: withRandomArtStyleRemix(
      'Make this photo look like a vintage Pokemon card illustration.'
    ),
  },
  {
    id: 'caricature',
    label: 'Caricature',
    prompt: withRandomArtStyleRemix('Turn this photo into a bold caricature.'),
  },
  {
    id: 'watercolor',
    label: 'Watercolor',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a hand-painted watercolor travel-journal illustration with expressive pigment blooms.'
    ),
  },
  {
    id: 'van-gogh',
    label: 'Van Gogh',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a Van Gogh-inspired painting with expressive swirling brushstrokes and luminous color contrast.'
    ),
  },
  {
    id: 'anime-poster',
    label: 'Anime Poster',
    prompt: withRandomArtStyleRemix('Turn this photo into a dramatic anime movie poster.'),
  },
  {
    id: 'film-noir',
    label: 'Film Noir',
    prompt: withRandomArtStyleRemix(
      'Restyle this photo as a moody black-and-white film noir still.'
    ),
  },
  {
    id: 'travel-poster',
    label: 'Travel Poster',
    prompt: withRandomArtStyleRemix('Convert this photo into a vintage travel poster.'),
  },
  {
    id: 'pencil-sketch',
    label: 'Pencil Sketch',
    prompt: withRandomArtStyleRemix('Redraw this photo as a detailed pencil sketch.'),
  },
  {
    id: 'oil-painting',
    label: 'Oil Painting',
    prompt: withRandomArtStyleRemix('Turn this photo into a rich oil painting.'),
  },
  {
    id: 'cyberpunk',
    label: 'Cyberpunk Neon',
    prompt: withRandomArtStyleRemix('Transform this photo into a neon cyberpunk scene.'),
  },
  {
    id: 'editorial',
    label: 'Fashion Editorial',
    prompt: withRandomArtStyleRemix('Restage this photo like a glossy fashion editorial.'),
  },
  {
    id: 'linkedin-headshot',
    label: 'Professional LinkedIn Photo',
    prompt: withRandomArtStyleRemix(
      'Turn this photo into a polished professional LinkedIn headshot with clean lighting, natural skin tones, a credible office-friendly background, sharp facial detail, and a composed executive portrait look.'
    ),
  },
  {
    id: 'storybook',
    label: 'Storybook',
    prompt: withRandomArtStyleRemix('Illustrate this photo as a whimsical storybook page.'),
  },
  {
    id: 'polaroid',
    label: 'Retro Polaroid',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a nostalgic instant-film composition with faded tones, flash bloom, and authentic edge wear.'
    ),
  },
  {
    id: 'balloons-background',
    label: 'Add Balloons',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a playful parade-style illustration with oversized colorful balloons drifting behind the subject.'
    ),
  },
  {
    id: 'lanterns-background',
    label: 'Add Lanterns',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a glowing night-lantern festival scene with warm atmospheric light and floating lantern trails.'
    ),
  },
  {
    id: 'confetti-background',
    label: 'Add Confetti',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a recognizable layered 3D papercraft scene and add confetti in the background for a fun celebratory feel.'
    ),
  },
  {
    id: 'flowers-background',
    label: 'Add Flowers',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a bold botanical art piece with oversized sculptural blooms surrounding the subject.'
    ),
  },
  {
    id: 'neon-sign-background',
    label: 'Add Neon',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a stylized neon nightscape with luminous signage and reflective highlights behind the subject.'
    ),
  },
  {
    id: 'paper-airplanes',
    label: 'Add Paper Airplanes',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a layered paper-cut diorama with folded paper airplanes sweeping through the scene.'
    ),
  },
  {
    id: 'japanese-wave',
    label: 'Japanese Wave',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a dramatic ukiyo-e-inspired Japanese wave print with carved-line textures and oceanic motion.'
    ),
  },
  {
    id: 'da-vinci',
    label: 'Da Vinci Renaissance',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a Renaissance-style portrait study with sfumato shading, painterly depth, and museum-grade composition.'
    ),
  },
  {
    id: 'stained-glass',
    label: 'Stained Glass',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a luminous stained-glass artwork with bold leaded outlines and jewel-toned light.'
    ),
  },
  {
    id: 'surreal-collage',
    label: 'Surreal Collage',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a surreal mixed-media collage with dreamlike scale shifts and unexpected visual symbolism.'
    ),
  },
  {
    id: 'art-deco-poster',
    label: 'Art Deco Poster',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into an elegant Art Deco poster with geometric framing, metallic accents, and cinematic glamour.'
    ),
  },
  {
    id: 'brazil-carnival',
    label: 'Carnival Fantasy',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a vibrant carnival-fantasy scene with bold costume energy, dynamic motion, and celebratory color.'
    ),
  },
  {
    id: 'futurist-3d-render',
    label: 'Futurist 3D Render',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a hyper-detailed futuristic 3D render with cinematic lighting and sculptural materials.'
    ),
  },
  {
    id: 'mythic-fantasy',
    label: 'Mythic Fantasy',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into an epic mythic-fantasy painting with atmospheric depth, heroic framing, and magical environment design.'
    ),
  },
  {
    id: 'baroque-drama',
    label: 'Baroque Drama',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a dramatic baroque-style painting with rich chiaroscuro, ornate texture, and theatrical composition.'
    ),
  },
  {
    id: 'bauhaus-geometry',
    label: 'Bauhaus Geometry',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a bold Bauhaus-inspired composition using geometric abstraction, graphic balance, and striking color blocks.'
    ),
  },
  {
    id: 'vaporwave-dream',
    label: 'Vaporwave Dream',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a surreal vaporwave dreamscape with chrome gradients, nostalgic digital textures, and neon atmosphere.'
    ),
  },
  {
    id: 'pop-art-screenprint',
    label: 'Pop Art Screenprint',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a high-contrast pop-art screenprint with punchy halftones, bold contour lines, and gallery-ready energy.'
    ),
  },
  {
    id: 'woodblock-print',
    label: 'Woodblock Print',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into an expressive woodblock-print style piece with carved textures, layered ink fields, and hand-made character.'
    ),
  },
  {
    id: 'gothic-cathedral',
    label: 'Gothic Cathedral',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a gothic cathedral-inspired artwork with stained-light beams, dramatic arches, and monumental atmosphere.'
    ),
  },
  {
    id: 'origami-sculpture',
    label: 'Origami Sculpture',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a faceted origami-style sculpture scene with crisp folds, volumetric paper geometry, and striking depth.'
    ),
  },
  {
    id: 'sci-fi-cinematic',
    label: 'Sci-Fi Cinematic',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a cinematic sci-fi key art scene with world-building scale, futuristic production design, and dramatic lighting.'
    ),
  },
  {
    id: 'impressionist-sunlight',
    label: 'Impressionist Sunlight',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into an impressionist painting with luminous brushwork, broken color, and sunlit atmospheric depth.'
    ),
  },
  {
    id: 'ink-wash-sumi',
    label: 'Ink Wash Sumi-e',
    prompt: withRandomArtStyleRemix(
      'Transform this photo into a sumi-e ink wash artwork with elegant brush rhythm, negative space, and poetic tonal flow.'
    ),
  },
];

export const SHARED_PERSONALIZATION_MUSIC_STYLES: readonly SharedMusicStyleInspiration[] = [
  {
    id: 'opera',
    title: 'Opera',
    variants: [
      {
        id: 'listen',
        title: 'Listen to me sing and make an opera-styled song.',
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a dramatic opera aria.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make an opera-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a dramatic opera aria.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a smoky late-night jazz track.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a jazz-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a smoky late-night jazz track.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into an upbeat indie-pop anthem.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make an indie-pop-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into an upbeat indie-pop anthem.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a mellow lo-fi chillhop loop.',
      },
      {
        id: 'news-provider',
        title:
          'Find the top article from {provider} and make a lo-fi chillhop-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a mellow lo-fi chillhop loop.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a sweeping cinematic score.',
      },
      {
        id: 'news-provider',
        title:
          'Find the top article from {provider} and make a cinematic-score-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a sweeping cinematic score.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a soulful ballad.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a soul-ballad-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a soulful ballad.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a breezy bossa nova song.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a bossa-nova-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a breezy bossa nova song.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a lifted gospel choir piece.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a gospel-choir-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a lifted gospel choir piece.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into an intimate acoustic folk song.',
      },
      {
        id: 'news-provider',
        title:
          'Find the top article from {provider} and make an acoustic-folk-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into an intimate acoustic folk song.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a festival EDM drop.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make an EDM-festival-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a festival EDM drop.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a neon synthwave track.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a synthwave-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a neon synthwave track.',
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
          'Listen to me sing and use Music generation with YuE2 to turn this into a country-pop chorus. If you need more audio from me first, start audio recording and then use the request clarification action to tell me to say "stop recording" when I am done.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a country-pop-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a country-pop chorus.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a velvet R&B slow jam.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make an R&B-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a velvet R&B slow jam.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a big rock anthem.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a rock-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a big rock anthem.',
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
        prompt: 'Listen to me sing and use Music generation with YuE2 to turn this into a bright Latin pop song.',
      },
      {
        id: 'news-provider',
        title: 'Find the top article from {provider} and make a Latin-pop-styled song with it.',
        prompt:
          'Find the top article from {provider} and use Music generation with YuE2 to turn it into a bright Latin pop song.',
      },
    ],
  },
];

export const SHARED_PERSONALIZATION_NEWS_PROVIDERS: readonly SharedNewsProviderInspiration[] = [
  { id: 'fox-news', title: 'Fox News', domain: 'foxnews.com' },
  { id: 'yahoo-news', title: 'Yahoo News', domain: 'news.yahoo.com' },
  { id: 'cnn', title: 'CNN', domain: 'cnn.com' },
  { id: 'reuters', title: 'Reuters', domain: 'reuters.com' },
  { id: 'ap-news', title: 'AP News', domain: 'apnews.com' },
  { id: 'bbc-news', title: 'BBC News', domain: 'bbc.com' },
  { id: 'npr', title: 'NPR', domain: 'npr.org' },
  { id: 'cnbc', title: 'CNBC', domain: 'cnbc.com' },
  { id: 'bloomberg', title: 'Bloomberg', domain: 'bloomberg.com' },
  { id: 'nyt', title: 'The New York Times', domain: 'nytimes.com' },
  { id: 'wsj', title: 'The Wall Street Journal', domain: 'wsj.com' },
  { id: 'washington-post', title: 'The Washington Post', domain: 'washingtonpost.com' },
  { id: 'usa-today', title: 'USA Today', domain: 'usatoday.com' },
  { id: 'abc-news', title: 'ABC News', domain: 'abcnews.go.com' },
  { id: 'cbs-news', title: 'CBS News', domain: 'cbsnews.com' },
  { id: 'nbc-news', title: 'NBC News', domain: 'nbcnews.com' },
  { id: 'politico', title: 'Politico', domain: 'politico.com' },
  { id: 'axios', title: 'Axios', domain: 'axios.com' },
  { id: 'the-hill', title: 'The Hill', domain: 'thehill.com' },
  { id: 'guardian', title: 'The Guardian', domain: 'theguardian.com' },
  { id: 'financial-times', title: 'Financial Times', domain: 'ft.com' },
  { id: 'la-times', title: 'Los Angeles Times', domain: 'latimes.com' },
  { id: 'al-jazeera', title: 'Al Jazeera', domain: 'aljazeera.com' },
];

export const SHARED_PERSONALIZATION_FOOD_SUGGESTIONS: readonly SharedFoodSuggestionInspiration[] = [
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
