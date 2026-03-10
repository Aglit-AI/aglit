type CollectHeadlines = (windowId: string) => Promise<unknown>;

export const runLatestNewsAction = async (windowId: string, collectHeadlines: CollectHeadlines) =>
  collectHeadlines(windowId);
