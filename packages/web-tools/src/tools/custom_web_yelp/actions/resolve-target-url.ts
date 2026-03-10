type YelpInputLike = {
  action: 'open' | 'find_food' | 'get_restaurant_details';
  query?: string;
  location?: string;
  restaurantUrl?: string;
  page: number;
};

type BuildSearchUrl = (query: string, location?: string, page?: number) => string;

export const resolveTargetUrl = (
  input: YelpInputLike,
  baseUrl: string,
  buildSearchUrl: BuildSearchUrl
) => {
  if (input.action === 'find_food') {
    if (!input.query) throw new Error('query is required for find_food action.');
    return buildSearchUrl(input.query, input.location, input.page);
  }
  if (input.action === 'get_restaurant_details') {
    if (!input.restaurantUrl)
      throw new Error('restaurantUrl is required for get_restaurant_details action.');
    return input.restaurantUrl;
  }
  return baseUrl;
};
