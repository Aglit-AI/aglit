type SongTransformAction = 'extend_song' | 'remix_song' | 'edit_song';

type SongTransformDeps = {
  clickSongAction: (windowId: string, action: SongTransformAction) => Promise<unknown>;
  fillAndSubmitSongForm: (windowId: string, input: any) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  getPageInfo: (windowId: string, reason: string) => Promise<{ url?: string }>;
  parseSongIdFromUrl: (url?: string) => string | undefined;
};

export const runSongTransformAction = async (
  action: SongTransformAction,
  windowId: string,
  input: { prompt?: string; lyrics?: string },
  deps: SongTransformDeps
) => {
  if (!input.prompt && !input.lyrics) {
    throw new Error('prompt or lyrics is required for extend/remix/edit actions.');
  }
  const clickResult = await deps.clickSongAction(windowId, action);
  await deps.sleep(800);
  const submitResult = await deps.fillAndSubmitSongForm(windowId, input);
  await deps.sleep(1200);
  const pageInfo = await deps.getPageInfo(windowId, 'Read Suno result page');
  const resultSongUrl = pageInfo.url;
  const resultSongId = deps.parseSongIdFromUrl(resultSongUrl);
  return {
    resultSongUrl,
    resultSongId,
    data: {
      clickResult: JSON.stringify(clickResult),
      submitResult: JSON.stringify(submitResult),
      resultUrl: resultSongUrl || '',
    },
  };
};
