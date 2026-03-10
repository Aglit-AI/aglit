type NetflixAction = 'open' | 'search' | 'play' | 'always_play' | 'stop_always_play';

type NetflixInputLike = {
  action: NetflixAction;
  query?: string;
};

type BuildSearchUrl = (query: string) => string;

export const resolveTargetUrl = (
  input: NetflixInputLike,
  baseUrl: string,
  buildSearchUrl: BuildSearchUrl
) => {
  if (input.action === 'search' || input.action === 'play') {
    if (!input.query) throw new Error('query is required for search or play actions.');
    return buildSearchUrl(input.query);
  }
  return baseUrl;
};
