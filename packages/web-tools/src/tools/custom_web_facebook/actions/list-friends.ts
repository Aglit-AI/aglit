type CollectFriends = () => Promise<unknown>;

export const runListFriendsAction = async (collectFriends: CollectFriends) => collectFriends();
