type SearchDeps = {
  submitWeatherSearch: (windowId: string, query: string) => Promise<any>;
  sleep: (ms: number) => Promise<void>;
  collectForecast: (windowId: string) => Promise<any>;
};

export const runSearchAction = async (
  windowId: string,
  query: string | undefined,
  deps: SearchDeps
) => {
  if (!query) throw new Error('query is required for search action.');
  const submitted = await deps.submitWeatherSearch(windowId, query);
  await deps.sleep(1200);
  return { ...(submitted || {}), ...(await deps.collectForecast(windowId)) };
};
