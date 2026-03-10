type SearchSongs = (
  windowId: string,
  query: string | undefined,
  maxResults: number
) => Promise<unknown>;

export const runSearchSongsAction = async (
  windowId: string,
  query: string | undefined,
  maxResults: number,
  searchSongs: SearchSongs
) => searchSongs(windowId, query, maxResults);
