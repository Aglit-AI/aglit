type CollectSearchResults = (windowId: string) => Promise<unknown[]>;

export const runFindFoodAction = async (
  windowId: string,
  page: number,
  collectSearchResults: CollectSearchResults
) => ({
  page,
  restaurants: await collectSearchResults(windowId),
});
