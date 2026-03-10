type DoordashInputLike = {
  action: 'open' | 'find_food' | 'make_cart';
  query?: string;
  restaurantUrl?: string;
};

type BuildSearchUrl = (query: string) => string;

export const resolveTargetUrl = (
  input: DoordashInputLike,
  baseUrl: string,
  buildSearchUrl: BuildSearchUrl
) => {
  if (input.action === 'find_food') {
    if (!input.query) throw new Error('query is required for find_food action.');
    return buildSearchUrl(input.query);
  }
  if (input.action === 'make_cart') {
    if (input.restaurantUrl) return input.restaurantUrl;
    if (!input.query) throw new Error('query or restaurantUrl is required for make_cart action.');
    return buildSearchUrl(input.query);
  }
  return baseUrl;
};
