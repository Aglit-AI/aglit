type WikipediaInputLike = {
  action: 'open' | 'search';
  query?: string;
};

type BuildSearchUrl = (query: string) => string;

export const resolveTargetUrl = (
  input: WikipediaInputLike,
  baseUrl: string,
  buildSearchUrl: BuildSearchUrl
) => {
  if (input.action === 'search') {
    if (!input.query) throw new Error('query is required for search action.');
    return buildSearchUrl(input.query);
  }
  return baseUrl;
};
