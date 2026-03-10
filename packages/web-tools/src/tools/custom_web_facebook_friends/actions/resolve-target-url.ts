type FacebookFriendsAction = 'open' | 'list_friends' | 'search_friends';

type InputLike = {
  action: FacebookFriendsAction;
  query?: string;
};

type BuildPeopleSearchUrl = (query: string) => string;

export const resolveTargetUrl = (
  input: InputLike,
  baseUrl: string,
  friendsUrl: string,
  buildPeopleSearchUrl: BuildPeopleSearchUrl
) => {
  if (input.action === 'list_friends') return friendsUrl;
  if (input.action === 'search_friends') {
    if (!input.query) throw new Error('query is required for search_friends action.');
    return buildPeopleSearchUrl(input.query);
  }
  return baseUrl;
};
