type ListSongs = (windowId: string) => Promise<unknown>;

export const runListSongsAction = async (windowId: string, listSongs: ListSongs) =>
  listSongs(windowId);
