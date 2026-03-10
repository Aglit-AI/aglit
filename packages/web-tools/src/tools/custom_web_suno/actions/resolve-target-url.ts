type SunoInputLike = {
  action: string;
  prompt?: string;
  lyrics?: string;
  audioPath?: string;
  query?: string;
  songUrl?: string;
  songId?: string;
};

type BuildSongUrl = (input: { songUrl?: string; songId?: string }) => string | null | undefined;

const requireSongUrl = (input: SunoInputLike, message: string, buildSongUrl: BuildSongUrl) => {
  const songUrl = buildSongUrl(input);
  if (!songUrl) throw new Error(message);
  return songUrl;
};

export const resolveTargetUrl = (
  input: SunoInputLike,
  baseUrl: string,
  buildSongUrl: BuildSongUrl
): string => {
  if (input.action === 'generate_song' || input.action === 'generate_from_audio') {
    if (input.action === 'generate_song' && !input.prompt && !input.lyrics) {
      throw new Error('prompt or lyrics is required for generate_song action.');
    }
    if (input.action === 'generate_from_audio' && !input.audioPath) {
      throw new Error('audioPath is required for generate_from_audio action.');
    }
    return `${baseUrl}/create`;
  }

  if (
    input.action === 'extend_song' ||
    input.action === 'remix_song' ||
    input.action === 'edit_song'
  ) {
    return requireSongUrl(
      input,
      'songUrl or songId is required for extend/remix/edit actions.',
      buildSongUrl
    );
  }
  if (input.action === 'play_song') {
    return requireSongUrl(
      input,
      'songUrl or songId is required for play_song action.',
      buildSongUrl
    );
  }
  if (input.action === 'download_audio') {
    const songUrl = buildSongUrl(input);
    if (songUrl) return songUrl;
    if (input.query) return `${baseUrl}/library`;
    throw new Error(
      'songUrl or songId is required for download_audio action (or provide query to search songs first).'
    );
  }
  if (input.action === 'list_songs' || input.action === 'search_songs') {
    return `${baseUrl}/library`;
  }
  return baseUrl;
};
