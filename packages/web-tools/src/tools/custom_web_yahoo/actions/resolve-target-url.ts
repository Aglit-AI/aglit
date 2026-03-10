type YahooInputLike = {
  action: 'open' | 'search' | 'latest_news' | 'search_news';
  query?: string;
};

type BuildSearchUrl = (query: string) => string;
type BuildNewsSearchUrl = (query: string) => string;

export const resolveTargetUrl = (
  input: YahooInputLike,
  baseUrl: string,
  newsUrl: string,
  buildSearchUrl: BuildSearchUrl,
  buildNewsSearchUrl: BuildNewsSearchUrl
) => {
  if (input.action === 'search') {
    if (!input.query) throw new Error('query is required for search action.');
    return buildSearchUrl(input.query);
  }
  if (input.action === 'latest_news') return newsUrl;
  if (input.action === 'search_news')
    return input.query ? buildNewsSearchUrl(input.query) : newsUrl;
  return baseUrl;
};
