type CollectRestaurantDetails = (windowId: string) => Promise<unknown>;

export const runGetRestaurantDetailsAction = async (
  windowId: string,
  collectRestaurantDetails: CollectRestaurantDetails
) => ({
  restaurant: await collectRestaurantDetails(windowId),
});
