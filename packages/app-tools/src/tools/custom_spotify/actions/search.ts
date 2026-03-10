type SearchActionArgs = {
  query?: string;
  searchOnly: (query: string) => void;
};

export const runSearchAction = async ({
  query,
  searchOnly,
}: SearchActionArgs): Promise<Record<string, unknown>> => {
  if (!query) {
    throw new Error('query is required for search action.');
  }
  searchOnly(query);
  return {
    searched: true,
    method: 'native-app',
    query,
  };
};
