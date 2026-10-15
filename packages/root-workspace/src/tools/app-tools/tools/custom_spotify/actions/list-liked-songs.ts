type ListLikedSongsActionArgs = {
  limit?: number;
  page?: number;
  sortBy?: 'default' | 'recent' | 'random';
  randomSeed?: number;
  listLikedSongsFromLocalCache: (
    page: number,
    limit?: number,
    options?: { sortBy?: 'default' | 'recent' | 'random'; randomSeed?: number }
  ) => Promise<{
    songs: Array<Record<string, unknown>>;
    diagnostics?: Record<string, unknown>;
  }>;
};

export const runListLikedSongsAction = async ({
  limit,
  page,
  sortBy,
  randomSeed,
  listLikedSongsFromLocalCache,
}: ListLikedSongsActionArgs): Promise<Record<string, unknown>> => {
  const safePage = page && page > 0 ? Math.floor(page) : 1;
  const result = await listLikedSongsFromLocalCache(safePage, limit, { sortBy, randomSeed });
  const diagnosticsSource =
    result.diagnostics && typeof result.diagnostics.source === 'string'
      ? result.diagnostics.source
      : undefined;
  const needsLogin = result.diagnostics && result.diagnostics.needsLogin === true ? true : false;
  const songs = result.songs;
  const normalizedSongs = songs.map(song => {
    const name = typeof song.name === 'string' ? song.name : undefined;
    const artist = typeof song.artist === 'string' ? song.artist : undefined;
    const album = typeof song.album === 'string' ? song.album : undefined;
    const url = typeof song.url === 'string' ? song.url : undefined;
    return {
      title: name,
      author: artist,
      name,
      artist,
      album,
      url,
    };
  });
  return {
    listed: true,
    method:
      diagnosticsSource === 'spotify-local-leveldb'
        ? 'spotify-local-leveldb-liked-songs'
        : 'spotify-local-cache-liked-songs',
    page: safePage,
    pageSize: limit,
    sortBy: sortBy || 'default',
    randomSeed,
    songCount: normalizedSongs.length,
    songsJson: JSON.stringify(normalizedSongs),
    diagnostics: result.diagnostics,
    failed: false,
    needsUserAction: needsLogin,
    userActionReason: needsLogin ? 'spotify_login_required_for_liked_songs' : undefined,
  };
};
