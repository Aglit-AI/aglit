type GenerateSongDeps = {
  collectVisibleSongIds: (windowId: string) => Promise<Set<string>>;
  waitForSubmitReadyAndClick: (windowId: string, input: any, timeoutMs: number) => Promise<any>;
  buildSubmitBlockedError: (action: any, submitAttempt: any) => string;
  validateSongSubmitAttempt: (input: any, action: any, submitAttempt: any) => void;
  sleep: (ms: number) => Promise<void>;
  waitForSongResult: (
    windowId: string,
    waitMs: number,
    baselineSongIds: Set<string>
  ) => Promise<any>;
  parseSongIdFromUrl: (url?: string) => string | undefined;
  verifyGeneratedSongResult: (
    windowId: string,
    input: any,
    songUrl: string,
    expectTitleMatch: boolean
  ) => Promise<{ songTitle?: string }>;
};

export const runGenerateSongAction = async (
  windowId: string,
  input: { maxWaitMs?: number },
  deps: GenerateSongDeps
) => {
  const baselineSongIds = await deps.collectVisibleSongIds(windowId);
  const submitAttempt = await deps.waitForSubmitReadyAndClick(windowId, input, 15000);
  if (!submitAttempt.submitted)
    throw new Error(deps.buildSubmitBlockedError('generate_song', submitAttempt));
  deps.validateSongSubmitAttempt(input, 'generate_song', submitAttempt);
  await deps.sleep(1200);
  const waitMs = input.maxWaitMs ?? 180000;
  const song = await deps.waitForSongResult(windowId, waitMs, baselineSongIds);
  const resultSongUrl = song.songUrl || undefined;
  const resultSongId = song.songId || deps.parseSongIdFromUrl(resultSongUrl);
  if (!resultSongUrl || !resultSongId)
    throw new Error('Suno did not surface a newly generated song link after create.');
  const expectTitleMatch = Boolean(
    submitAttempt?.lastResult && submitAttempt.lastResult.titleSet === true
  );
  const metadata = await deps.verifyGeneratedSongResult(
    windowId,
    input,
    resultSongUrl,
    expectTitleMatch
  );
  return {
    resultSongUrl,
    resultSongId,
    data: buildGenerateSongData(
      submitAttempt,
      baselineSongIds.size,
      waitMs,
      resultSongUrl,
      metadata.songTitle
    ),
  };
};

const buildGenerateSongData = (
  submitAttempt: any,
  baselineSongCount: number,
  waitedMs: number,
  resultSongUrl?: string,
  songTitle?: string
) => ({
  submitResult: JSON.stringify(submitAttempt.lastResult || {}),
  submitAttempts: String(submitAttempt.attempts),
  submitWaitedMs: String(submitAttempt.waitedMs),
  baselineSongCount: String(baselineSongCount),
  waitedMs: String(waitedMs),
  resultUrl: resultSongUrl || '',
  resultSongTitle: songTitle || '',
});
