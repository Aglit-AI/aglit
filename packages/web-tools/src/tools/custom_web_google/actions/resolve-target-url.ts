type GoogleAction =
  | 'open'
  | 'search'
  | 'search_images'
  | 'search_news'
  | 'latest_news'
  | 'search_maps'
  | 'open_gmail'
  | 'open_calendar'
  | 'switch_account'
  | 'google_login_assist'
  | 'click_continue_with_google';

type InputLike = {
  action: GoogleAction;
  query?: string;
  continueUrl?: string;
};

type BuildSearchUrl = (query: string) => string;
type BuildImageSearchUrl = (query: string) => string;
type BuildNewsSearchUrl = (query: string) => string;
type BuildMapsSearchUrl = (query: string) => string;

export const resolveTargetUrl = (
  input: InputLike,
  baseUrl: string,
  newsTopStoriesUrl: string,
  buildSearchUrl: BuildSearchUrl,
  buildImageSearchUrl: BuildImageSearchUrl,
  buildNewsSearchUrl: BuildNewsSearchUrl,
  buildMapsSearchUrl: BuildMapsSearchUrl
) => {
  if (
    input.action === 'search' ||
    input.action === 'search_images' ||
    input.action === 'search_news'
  ) {
    if (!input.query) throw new Error('query is required for search action.');
    if (input.action === 'search_images') return buildImageSearchUrl(input.query);
    if (input.action === 'search_news') return buildNewsSearchUrl(input.query);
    return buildSearchUrl(input.query);
  }
  if (input.action === 'latest_news') return newsTopStoriesUrl;
  if (input.action === 'search_maps') {
    if (!input.query) throw new Error('query is required for search_maps action.');
    return buildMapsSearchUrl(input.query);
  }
  if (input.action === 'open_gmail') return 'https://mail.google.com';
  if (input.action === 'open_calendar') return 'https://calendar.google.com';
  if (input.action === 'switch_account') {
    return `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(baseUrl)}`;
  }
  if (input.action === 'google_login_assist') {
    const continueUrl = input.continueUrl || baseUrl;
    return `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`;
  }
  return baseUrl;
};
