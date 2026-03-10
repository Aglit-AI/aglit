type RedditAction = 'open' | 'search' | 'open_subreddit' | 'view_popular';

type RedditInputLike = {
  action: RedditAction;
  query?: string;
  subreddit?: string;
};

type BuildSearchUrl = (query: string) => string;
type BuildSubredditUrl = (subreddit: string) => string;

export const resolveTargetUrl = (
  input: RedditInputLike,
  actionUrls: Record<'open' | 'view_popular', string>,
  buildSearchUrl: BuildSearchUrl,
  buildSubredditUrl: BuildSubredditUrl
) => {
  if (input.action === 'search') {
    if (!input.query) throw new Error('query is required for search action.');
    return buildSearchUrl(input.query);
  }
  if (input.action === 'open_subreddit') {
    if (!input.subreddit) throw new Error('subreddit is required for open_subreddit action.');
    return buildSubredditUrl(input.subreddit);
  }
  return actionUrls[input.action as 'open' | 'view_popular'];
};
