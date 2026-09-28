type SearchPlaylistsActionArgs = {
  query?: string;
  limit?: number;
  searchPlaylistsViaWeb: (query: string, limit?: number) => Promise<Array<Record<string, unknown>>>;
};

export const runSearchPlaylistsAction = async ({
  query,
  limit,
  searchPlaylistsViaWeb,
}: SearchPlaylistsActionArgs): Promise<Record<string, unknown>> => {
  if (!query) {
    throw new Error('query is required for search_playlists action.');
  }
  const playlists = await searchPlaylistsViaWeb(query, limit);
  return {
    searched: true,
    method: 'spotify-web-playlists',
    query,
    playlistCount: playlists.length,
    playlistsJson: JSON.stringify(playlists),
  };
};
