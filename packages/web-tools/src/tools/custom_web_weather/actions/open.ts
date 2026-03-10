type CollectForecast = (windowId: string) => Promise<unknown>;

export const runOpenAction = async (windowId: string, collectForecast: CollectForecast) =>
  collectForecast(windowId);
