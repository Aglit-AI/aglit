type AmazonAction = 'open' | 'search' | 'view_cart' | 'track_orders' | 'view_deals' | 'view_lists';

type AmazonInputLike = {
  action: AmazonAction;
  query?: string;
};

type BuildSearchUrl = (query: string) => string;

export const resolveTargetUrl = (
  input: AmazonInputLike,
  actionUrls: Record<Exclude<AmazonAction, 'search'>, string>,
  buildSearchUrl: BuildSearchUrl
) => {
  if (input.action === 'search') {
    if (!input.query) throw new Error('query is required for search action.');
    return buildSearchUrl(input.query);
  }
  return actionUrls[input.action];
};
