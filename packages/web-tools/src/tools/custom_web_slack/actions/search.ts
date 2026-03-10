type RunSearchRedirect = (
  windowId: string,
  tabId: number | undefined,
  query: string
) => Promise<unknown>;

export const runSearchAction = async (
  windowId: string,
  tabId: number | undefined,
  query: string | undefined,
  workspaceId: string | undefined,
  runSearchRedirect: RunSearchRedirect
) => {
  if (!query) throw new Error('query is required for search action.');
  if (workspaceId) return undefined;
  return runSearchRedirect(windowId, tabId, query);
};
