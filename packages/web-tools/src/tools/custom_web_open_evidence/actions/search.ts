type SearchDeps = {
  sleep: (ms: number) => Promise<void>;
  submitSearch: (windowId: string, query: string) => Promise<void>;
};

export const runSearchAction = async (
  windowId: string,
  query: string | undefined,
  deps: SearchDeps
) => {
  if (!query) throw new Error('query is required for search action.');
  await deps.sleep(1500);
  await deps.submitSearch(windowId, query);
  return {};
};
