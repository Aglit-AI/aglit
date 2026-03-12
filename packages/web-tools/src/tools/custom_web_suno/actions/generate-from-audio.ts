type GenerateFromAudioDeps = {
  maybeCompressAudioForUpload: (audioPath: string) => {
    path: string;
    changed?: boolean;
    note?: string;
  };
  collectVisibleSongIds: (windowId: string) => Promise<Set<string>>;
  selectAudioInputFile: (
    windowId: string,
    audioPath: string
  ) => Promise<{ selected: boolean; lastError?: string }>;
  acceptUploadTermsIfPresent: (windowId: string) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  waitForSubmitReadyAndClick: (windowId: string, input: any, timeoutMs: number) => Promise<any>;
  buildSubmitBlockedError: (action: any, submitAttempt: any) => string;
  validateSongSubmitAttempt: (input: any, action: any, submitAttempt: any) => void;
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

type GenerateFromAudioInput = {
  audioPath: string;
  maxWaitMs?: number;
  prompt?: string;
  style?: string;
  title?: string;
  lyrics?: string;
  instrumental?: boolean;
};

export const runGenerateFromAudioAction = async (
  windowId: string,
  input: GenerateFromAudioInput,
  deps: GenerateFromAudioDeps
) => {
  const core = await runAudioGenerationCore(windowId, input, deps);
  return {
    resultSongUrl: core.resultSongUrl,
    resultSongId: core.resultSongId,
    data: buildGenerateFromAudioData({
      selected: core.selected,
      submitAttempt: core.submitAttempt,
      baselineSongCount: core.baselineSongCount,
      preparedPath: core.prepared.path,
      preparedNote: core.prepared.note,
      preparedChanged: core.prepared.changed,
      waitMs: core.waitMs,
      resultSongUrl: core.resultSongUrl,
      songTitle: core.songTitle,
    }),
  };
};

const runAudioGenerationCore = async (
  windowId: string,
  input: GenerateFromAudioInput,
  deps: GenerateFromAudioDeps
) => {
  const prepared = deps.maybeCompressAudioForUpload(input.audioPath);
  const baselineSongIds = await deps.collectVisibleSongIds(windowId);
  const selected = await deps.selectAudioInputFile(windowId, prepared.path);
  if (!selected.selected)
    throw new Error(
      `Failed to select audio input file on Suno create page. Error: ${selected.lastError || 'unknown'}`
    );
  await deps.acceptUploadTermsIfPresent(windowId);
  await deps.sleep(800);
  const submitAttempt = await deps.waitForSubmitReadyAndClick(windowId, input, 20000);
  if (!submitAttempt.submitted)
    throw new Error(deps.buildSubmitBlockedError('generate_from_audio', submitAttempt));
  deps.validateSongSubmitAttempt(input, 'generate_from_audio', submitAttempt);
  await deps.sleep(1200);
  const waitMs = input.maxWaitMs ?? 180000;
  const song = await deps.waitForSongResult(windowId, waitMs, baselineSongIds);
  const resultSongUrl = song.songUrl || undefined;
  const resultSongId = song.songId || deps.parseSongIdFromUrl(resultSongUrl);
  if (!resultSongUrl || !resultSongId)
    throw new Error('Suno did not surface a newly generated song link after upload.');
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
    prepared,
    selected,
    submitAttempt,
    baselineSongCount: baselineSongIds.size,
    waitMs,
    resultSongUrl,
    resultSongId,
    songTitle: metadata.songTitle,
  };
};

const buildGenerateFromAudioData = (params: {
  selected: { selected: boolean; lastError?: string };
  submitAttempt: any;
  baselineSongCount: number;
  preparedPath: string;
  preparedNote?: string;
  preparedChanged?: boolean;
  waitMs: number;
  resultSongUrl?: string;
  songTitle?: string;
}) => ({
  selectedInput: JSON.stringify(params.selected),
  submitResult: JSON.stringify(params.submitAttempt.lastResult || {}),
  submitAttempts: String(params.submitAttempt.attempts),
  submitWaitedMs: String(params.submitAttempt.waitedMs),
  baselineSongCount: String(params.baselineSongCount),
  uploadPrep: params.preparedNote
    ? params.preparedNote
    : params.preparedChanged
      ? 'audio_compressed'
      : 'audio_original',
  uploadAudioPath: params.preparedPath,
  waitedMs: String(params.waitMs),
  resultUrl: params.resultSongUrl || '',
  resultSongTitle: params.songTitle || '',
});
