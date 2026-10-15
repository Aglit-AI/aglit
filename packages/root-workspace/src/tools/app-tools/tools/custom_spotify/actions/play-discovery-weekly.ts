type DiscoveryPlaylist = { url: string; name?: string; imageUrl?: string };

type PlayDiscoveryWeeklyActionArgs = {
  findDiscoveryWeeklyPlaylist: () => Promise<DiscoveryPlaylist | null>;
  playPlaylistInSpotifyApp: (playlistUrl: string) => Promise<boolean>;
  triggerAvatarDance: () => Promise<void>;
};

export const runPlayDiscoveryWeeklyAction = async ({
  findDiscoveryWeeklyPlaylist,
  playPlaylistInSpotifyApp,
  triggerAvatarDance,
}: PlayDiscoveryWeeklyActionArgs): Promise<Record<string, unknown>> => {
  const playlist = await findDiscoveryWeeklyPlaylist();
  if (!playlist) {
    return { foundDiscoveryWeekly: false, played: false, method: 'spotify-web-playlists' };
  }
  const played = await playPlaylistInSpotifyApp(playlist.url);
  if (played) await triggerAvatarDance();
  return {
    foundDiscoveryWeekly: true,
    played,
    method: 'native-app-playlist',
    playlistUrl: playlist.url,
    playlistName: playlist.name || 'Discover Weekly',
    playlistImageUrl: playlist.imageUrl,
  };
};
