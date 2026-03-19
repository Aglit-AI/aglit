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
  const diagnosticsReason =
    result.diagnostics && typeof result.diagnostics.reason === 'string'
      ? result.diagnostics.reason
      : undefined;
  const hardFailure = diagnosticsReason === 'recent_liked_sort_not_supported_locally';
  const diagnosticsSource =
    result.diagnostics && typeof result.diagnostics.source === 'string'
      ? result.diagnostics.source
      : undefined;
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
    failed: hardFailure,
    failureMessage: hardFailure
      ? 'Recent liked songs ordering is not available from local Spotify cache data.'
      : undefined,
    needsUserAction:
      hardFailure ||
      result.diagnostics?.needsLogin === true ||
      result.diagnostics?.lowConfidence === true,
    userActionReason: hardFailure
      ? 'spotify_recent_liked_songs_not_supported_locally'
      : result.diagnostics?.needsLogin === true
        ? 'spotify_login_required_for_liked_songs'
        : result.diagnostics?.lowConfidence === true
          ? 'spotify_liked_songs_local_cache_unreliable'
          : undefined,
  };
};
