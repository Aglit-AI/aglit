type CartMode = 'cart_created' | 'checklist_only' | 'top_dishes_only';
type LoginState = 'signed_in' | 'signed_out' | 'unknown';

type DoordashInputLike = {
  query?: string;
  restaurantName?: string;
  restaurantUrl?: string;
  items: string[];
  maxItems: number;
};

export const resolveRestaurantContext = async (nav: any, input: DoordashInputLike, deps: any) => {
  if (input.restaurantUrl) {
    return {
      nav,
      selectedRestaurant: { title: input.restaurantName || '', url: input.restaurantUrl },
    };
  }
  const restaurants = await deps.collectRestaurants(nav.windowId);
  const picked = deps.selectRestaurant(restaurants, input);
  if (!picked?.url) throw new Error('Unable to resolve a DoorDash restaurant for make_cart.');
  const selectedRestaurant = { title: picked.title, url: picked.url };
  const nextNav = await deps.navigateTo(
    picked.url,
    { ...input, windowId: nav.windowId },
    'Open DoorDash restaurant'
  );
  await deps.sleep(1500);
  return { nav: nextNav, selectedRestaurant };
};

export const buildCartState = async (
  windowId: string,
  input: DoordashInputLike,
  selectedRestaurant: { title: string; url: string },
  deps: any
) => {
  const loginState: LoginState = await deps.detectLoginState(windowId);
  const menu = await deps.collectRestaurantMenu(windowId);
  const mismatch = !deps.restaurantTitlesLikelyMatch(
    selectedRestaurant.title,
    menu.restaurant?.title
  );
  const desiredItems = deps.buildDesiredItems(
    input.items,
    menu.topDishes,
    menu.menuItems,
    input.maxItems
  );
  const cartChecklist = deps.buildChecklist(
    input.items,
    menu.topDishes,
    menu.menuItems,
    input.maxItems
  );
  let mode: CartMode = loginState === 'signed_in' ? 'checklist_only' : 'top_dishes_only';
  let note =
    loginState === 'signed_in'
      ? 'Attempted to add suggested items to the DoorDash cart without placing any order.'
      : 'Signed-in DoorDash session not detected. Returning top dishes/checklist only and not attempting any order flow.';
  let itemsAdded: any[] = [];
  let itemsSkipped: any[] = [];
  if (mismatch) {
    note =
      'DoorDash opened a restaurant page that does not plausibly match the intended place. Returning checklist context only and not attempting any add-to-cart flow.';
  } else if (loginState === 'signed_in' && desiredItems.length > 0) {
    const results = await deps.addItemsToCart(windowId, desiredItems);
    itemsAdded = results.itemsAdded;
    itemsSkipped = results.itemsSkipped;
    mode = itemsAdded.length > 0 ? 'cart_created' : 'checklist_only';
    if (itemsAdded.length === 0)
      note =
        'DoorDash sign-in was detected, but no items could be confidently added. Returning a checklist only and not placing any order.';
  }
  return {
    restaurant: {
      title: menu.restaurant?.title || selectedRestaurant.title,
      url: menu.restaurant?.url || selectedRestaurant.url,
      imageUrl: menu.restaurant?.imageUrl || null,
    },
    loginState,
    mode,
    menuItems: menu.menuItems,
    topDishes: menu.topDishes,
    cartChecklist,
    itemsAdded,
    itemsSkipped,
    note,
  };
};
