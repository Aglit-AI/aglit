type CrunchyrollAction = 'open' | 'search' | 'play' | 'play_on_tv' | 'play_episode_on_tv';

type CrunchyrollInputLike = {
  action: CrunchyrollAction;
  query?: string;
};

type BuildSearchUrl = (query: string) => string;

export const resolveTargetUrl = (
  input: CrunchyrollInputLike,
  baseUrl: string,
  buildSearchUrl: BuildSearchUrl
) => {
  if (input.action === 'search' || input.action === 'play') {
    if (!input.query) throw new Error('query is required for search or play actions.');
    return buildSearchUrl(input.query);
  }
  return baseUrl;
};
