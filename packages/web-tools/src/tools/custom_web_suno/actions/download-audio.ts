type DownloadAudioDeps = {
  buildSongUrl: (input: { songUrl?: string; songId?: string }) => string | null | undefined;
  searchSongs: (
    windowId: string,
    query: string,
    maxResults: number
  ) => Promise<{
    songs: Array<{ title?: string; url?: string }>;
    query: string;
    count: number;
    totalCandidates: number;
  }>;
  navigateTo: (
    url: string,
    input: any,
    reason: string,
    allowTimeout: boolean
  ) => Promise<{ windowId: string }>;
  downloadAudio: (
    windowId: string,
    downloadFileName?: string
  ) => Promise<{
    downloadedFilePath?: string;
    songTitle?: string;
    albumArtUrl?: string;
    audioSrc?: string;
    message?: string;
  }>;
};

export const runDownloadAudioAction = async (
  navWindowId: string,
  input: {
    songUrl?: string;
    songId?: string;
    query?: string;
    maxResults?: number;
    downloadFileName?: string;
  },
  deps: DownloadAudioDeps
) => {
  let selectedSongUrl = deps.buildSongUrl(input);
  let searchSelection:
    | {
        query: string;
        count: number;
        totalCandidates: number;
        songs: Array<{ title?: string; url?: string }>;
      }
    | undefined;
  if (!selectedSongUrl && input.query) {
    searchSelection = await deps.searchSongs(navWindowId, input.query, input.maxResults ?? 10);
    const firstMatch = searchSelection.songs.find(
      song => typeof song?.url === 'string' && song.url.trim().length > 0
    );
    if (!firstMatch?.url) throw new Error(`No Suno songs matched query "${input.query}".`);
    selectedSongUrl = firstMatch.url.trim();
  }
  const downloadWindowId = selectedSongUrl
    ? (
        await deps.navigateTo(
          selectedSongUrl,
          { ...input, windowId: navWindowId },
          'Open Suno song page for download',
          false
        )
      ).windowId
    : navWindowId;
  const downloaded = await deps.downloadAudio(downloadWindowId, input.downloadFileName);
  return {
    downloaded,
    data: {
      ...(downloaded.audioSrc ? { audioSrc: downloaded.audioSrc } : {}),
      ...(downloaded.message ? { message: downloaded.message } : {}),
      ...(downloaded.songTitle ? { songTitle: downloaded.songTitle } : {}),
      ...(downloaded.albumArtUrl ? { albumArtUrl: downloaded.albumArtUrl } : {}),
      ...(selectedSongUrl ? { selectedSongUrl } : {}),
      ...(searchSelection ? { searchSelection: JSON.stringify(searchSelection) } : {}),
    },
  };
};
