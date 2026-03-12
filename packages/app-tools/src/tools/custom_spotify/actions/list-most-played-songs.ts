type ListMostPlayedSongsActionArgs = {
  limit?: number;
  page?: number;
  listMostPlayedSongsFromLocalCache: (
    page: number,
    limit?: number
  ) => Promise<{
    songs: Array<Record<string, unknown>>;
    diagnostics?: Record<string, unknown>;
  }>;
};

export const runListMostPlayedSongsAction = async ({
  limit,
  page,
  listMostPlayedSongsFromLocalCache,
}: ListMostPlayedSongsActionArgs): Promise<Record<string, unknown>> => {
  const safePage = page && page > 0 ? Math.floor(page) : 1;
  const result = await listMostPlayedSongsFromLocalCache(safePage, limit);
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
    const playCount = typeof song.playCount === 'number' ? song.playCount : undefined;
    return {
      title: name,
      author: artist,
      name,
      artist,
      album,
      url,
      playCount,
    };
  });

  return {
    listed: true,
    method:
      diagnosticsSource === 'spotify-local-leveldb'
        ? 'spotify-local-leveldb-most-played'
        : 'spotify-local-cache-most-played',
    page: safePage,
    pageSize: limit,
    songCount: normalizedSongs.length,
    songsJson: JSON.stringify(normalizedSongs),
    diagnostics: result.diagnostics,
    needsUserAction: false,
  };
};
