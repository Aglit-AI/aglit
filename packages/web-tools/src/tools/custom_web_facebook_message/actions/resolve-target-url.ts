type BuildPeopleSearchUrl = (query: string) => string;

type InputLike = {
  exactProfileUrl?: string;
  searchQuery?: string;
};

export const resolveTargetUrl = (
  input: InputLike,
  buildPeopleSearchUrl: BuildPeopleSearchUrl
): string => {
  if (input.exactProfileUrl) return input.exactProfileUrl;
  if (!input.searchQuery) {
    throw new Error('Provide exactUserId/profileUrl or searchQuery.');
  }
  return buildPeopleSearchUrl(input.searchQuery);
};
