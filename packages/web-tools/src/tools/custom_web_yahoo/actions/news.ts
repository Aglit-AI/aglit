type CollectHeadlines = (windowId: string) => Promise<unknown>;

export const runNewsAction = async (windowId: string, collectHeadlines: CollectHeadlines) =>
  collectHeadlines(windowId);
