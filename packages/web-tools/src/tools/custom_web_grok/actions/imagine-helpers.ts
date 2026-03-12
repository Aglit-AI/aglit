type ImagineType = 'image' | 'video';

type ImagineInput = {
  prompt?: string;
  imagineType?: ImagineType;
  waitMs: number;
  generationTimeoutMs: number;
  downloadResult: boolean;
  downloadResultTimeoutMs: number;
  autoPlayResult: boolean;
  startImageUrl?: string;
  startImageFilePath?: string;
};

type NavigationLike = {
  windowId: string;
};

type StartImageResult = { filePath: string; source: 'url' | 'data_url' | 'file' } | null;
type DownloadResult = { filePath: string; fileName: string } | null;

type ImagineDeps = {
  sleep: (ms: number) => Promise<void>;
  returnToImagine: (windowId: string) => Promise<void>;
  uploadStartImage: (args: { windowId: string; filePath: string }) => Promise<unknown>;
  waitForImagineComposerReady: (windowId: string, timeoutMs?: number) => Promise<unknown>;
  guessDownloadFileName: (args: { url: string; imagineType: ImagineType }) => string;
  downloadFileToSession: (args: {
    windowId: string;
    url: string;
    fileName: string;
    timeoutMs: number;
  }) => Promise<string>;
  downloadFileViaDirectFetch: (args: {
    url: string;
    fileName: string;
    timeoutMs: number;
  }) => Promise<string>;
  playVideo: (path: string) => Promise<void>;
};

export const ensureImaginePrompt = (prompt?: string): string => {
  if (!prompt) {
    throw new Error('prompt is required for imagine action.');
  }
  return prompt;
};

export const waitForStartImageReady = async (
  input: ImagineInput,
  nav: NavigationLike,
  startImage: StartImageResult,
  deps: ImagineDeps
) => {
  if (!startImage) return;
  await deps.returnToImagine(nav.windowId);
  await deps.sleep(Math.max(200, Math.min(input.waitMs, 2000)));
  await deps.uploadStartImage({ windowId: nav.windowId, filePath: startImage.filePath });
  await deps.waitForImagineComposerReady(nav.windowId, 3000);
  await deps.sleep(500);
};

export const ensureImagineStarted = (started: unknown): Record<string, unknown> => {
  if (!started || typeof started !== 'object') {
    return {
      started: false,
      confirmed: false,
      warning: 'submission_unconfirmed',
      reason: 'unexpected_submit_response',
    };
  }
  const record = started as Record<string, unknown>;
  if (record.started === true) {
    return {
      ...record,
      confirmed: true,
    };
  }
  const reason = typeof record.reason === 'string' ? record.reason : 'submit_not_confirmed';
  if (reason === 'not_logged_in_or_blocked' || reason === 'no_prompt_input') {
    throw new Error(`Grok imagine could not start (${reason}).`);
  }
  return {
    ...record,
    started: false,
    confirmed: false,
    warning: 'submission_unconfirmed',
    reason,
  };
};

export const ensureImagineResult = (result: unknown, timeoutMs: number) => {
  if (!result || typeof result !== 'object' || !(result as any).found) {
    throw new Error(`Grok imagine timed out after ${timeoutMs}ms.`);
  }
};

export const extractResultUrl = (result: unknown): string =>
  result && typeof result === 'object' && typeof (result as any).url === 'string'
    ? ((result as any).url as string)
    : '';

export const attemptDownload = async (
  input: ImagineInput,
  nav: NavigationLike,
  imagineType: ImagineType,
  resultUrl: string,
  deps: ImagineDeps
): Promise<{ downloadedResult: DownloadResult; downloadedResultError: string | null }> => {
  if (!input.downloadResult || !resultUrl.trim()) {
    return { downloadedResult: null, downloadedResultError: null };
  }
  const fileName = deps.guessDownloadFileName({ url: resultUrl, imagineType });
  try {
    const filePath = await deps.downloadFileToSession({
      windowId: nav.windowId,
      url: resultUrl,
      fileName,
      timeoutMs: input.downloadResultTimeoutMs,
    });
    return { downloadedResult: { filePath, fileName }, downloadedResultError: null };
  } catch (error) {
    const primaryError = error instanceof Error ? error.message : String(error);
    try {
      const filePath = await deps.downloadFileViaDirectFetch({
        url: resultUrl,
        fileName,
        timeoutMs: input.downloadResultTimeoutMs,
      });
      return { downloadedResult: { filePath, fileName }, downloadedResultError: null };
    } catch (fallbackError) {
      const fallback =
        fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      return {
        downloadedResult: null,
        downloadedResultError: `${primaryError}; direct_fetch_fallback_failed: ${fallback}`,
      };
    }
  }
};

export const maybePlayVideo = async (
  input: ImagineInput,
  imagineType: ImagineType,
  downloadedResult: DownloadResult,
  deps: ImagineDeps
) => {
  if (!(input.autoPlayResult && imagineType === 'video' && downloadedResult?.filePath)) {
    return null;
  }
  const playback: { requested: boolean; success: boolean; error?: string } = {
    requested: true,
    success: false,
  };
  try {
    await Promise.race([
      deps.playVideo(downloadedResult.filePath),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('play_video_timeout_after_10000ms')), 10_000)
      ),
    ]);
    playback.success = true;
  } catch (error) {
    playback.error = error instanceof Error ? error.message : String(error);
  }
  return playback;
};
