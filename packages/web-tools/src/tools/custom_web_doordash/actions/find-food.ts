type FindFoodDeps = {
  clickNextPage: (windowId: string | undefined, page: number) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  collectRestaurants: (windowId: string) => Promise<unknown[]>;
};

export const runFindFoodAction = async (
  windowId: string,
  page: number,
  pageWaitMs: number,
  deps: FindFoodDeps
) => {
  if (page > 1) {
    for (let currentPage = 2; currentPage <= page; currentPage += 1) {
      const advanced = await deps.clickNextPage(windowId, currentPage);
      if (!advanced) throw new Error(`Unable to move to page ${currentPage}.`);
      await deps.sleep(pageWaitMs);
    }
  }
  return {
    page,
    restaurants: await deps.collectRestaurants(windowId),
  };
};
