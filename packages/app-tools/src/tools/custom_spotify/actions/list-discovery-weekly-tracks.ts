type DiscoveryPlaylist = { url: string; name?: string; imageUrl?: string };

type ListDiscoveryWeeklyTracksActionArgs = {
  limit?: number;
  findDiscoveryWeeklyPlaylist: () => Promise<DiscoveryPlaylist | null>;
  listPlaylistTracksViaWeb: (
    playlistUrl: string,
    limit?: number
  ) => Promise<Array<Record<string, unknown>>>;
};

export const runListDiscoveryWeeklyTracksAction = async ({
  limit,
  findDiscoveryWeeklyPlaylist,
  listPlaylistTracksViaWeb,
}: ListDiscoveryWeeklyTracksActionArgs): Promise<Record<string, unknown>> => {
  const playlist = await findDiscoveryWeeklyPlaylist();
  if (!playlist) {
    return {
      foundDiscoveryWeekly: false,
      method: 'spotify-web-playlists',
      trackCount: 0,
      tracksJson: '[]',
    };
  }
  const tracks = await listPlaylistTracksViaWeb(playlist.url, limit);
  return {
    foundDiscoveryWeekly: true,
    method: 'spotify-web-playlists',
    playlistUrl: playlist.url,
    playlistName: playlist.name || 'Discover Weekly',
    playlistImageUrl: playlist.imageUrl,
    trackCount: tracks.length,
    tracksJson: JSON.stringify(tracks),
  };
};
