type PlaySong = (windowId: string) => Promise<unknown>;

export const runPlaySongAction = async (windowId: string, playSong: PlaySong) => playSong(windowId);
