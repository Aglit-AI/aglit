import {
  attemptDownload,
  ensureImaginePrompt,
  ensureImagineResult,
  ensureImagineStarted,
  extractResultUrl,
  maybePlayVideo,
  waitForStartImageReady,
} from './imagine-helpers';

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
  appId?: string;
  screenshotPath?: string;
};

type StartImageResult = { filePath: string; source: 'url' | 'data_url' | 'file' } | null;

type ImagineDeps = {
  sleep: (ms: number) => Promise<void>;
  prepareStartImage: (args: {
    windowId: string;
    startImageUrl?: string;
    startImageFilePath?: string;
  }) => Promise<StartImageResult>;
  returnToImagine: (windowId: string) => Promise<void>;
  uploadStartImage: (args: { windowId: string; filePath: string }) => Promise<unknown>;
  waitForImagineComposerReady: (windowId: string, timeoutMs?: number) => Promise<unknown>;
  captureBrowserView: (
    windowId: string,
    reason: string
  ) => Promise<{ screenshotPath?: string } | undefined>;
  captureStartImage: (appId: string | undefined, reason: string) => Promise<string | undefined>;
  startImagine: (args: {
    windowId: string;
    prompt: string;
    imagineType: ImagineType;
  }) => Promise<unknown>;
  waitForImagineResult: (args: {
    windowId: string;
    imagineType: ImagineType;
    timeoutMs: number;
    allowStatusWithoutProgress?: boolean;
  }) => Promise<unknown>;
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

export const runImagineAction = async (
  input: ImagineInput,
  nav: NavigationLike,
  deps: ImagineDeps
) => {
  const prompt = ensureImaginePrompt(input.prompt);
  const imagineType = input.imagineType ?? 'image';
  const startImage = await deps.prepareStartImage({
    windowId: nav.windowId,
    startImageUrl: input.startImageUrl,
    startImageFilePath: input.startImageFilePath,
  });
  await waitForStartImageReady(input, nav, startImage, deps);

  const startView = await deps.captureBrowserView(nav.windowId, 'Grok imagine: start snapshot');
  const startScreenshotPath =
    startView?.screenshotPath ??
    (await deps.captureStartImage(nav.appId, 'Grok imagine: start image'));
  const started = ensureImagineStarted(
    await deps.startImagine({ windowId: nav.windowId, prompt, imagineType })
  );
  const result = await deps.waitForImagineResult({
    windowId: nav.windowId,
    imagineType,
    timeoutMs: input.generationTimeoutMs,
    allowStatusWithoutProgress: started.confirmed === true,
  });
  ensureImagineResult(result, input.generationTimeoutMs);

  const resultUrl = extractResultUrl(result);
  const { downloadedResult, downloadedResultError } = await attemptDownload(
    input,
    nav,
    imagineType,
    resultUrl,
    deps
  );
  const playback = await maybePlayVideo(input, imagineType, downloadedResult, deps);
  const resultView = await deps.captureBrowserView(nav.windowId, 'Grok imagine: result snapshot');
  const resultScreenshotPath =
    resultView?.screenshotPath ??
    (await deps.captureStartImage(nav.appId, 'Grok imagine: result image (post-generation)'));
  const canonicalStartScreenshotPath = startScreenshotPath ?? resultScreenshotPath;

  return {
    data: {
      action: 'imagine',
      imagineType,
      navScreenshotPath: nav.screenshotPath,
      startScreenshotPath: canonicalStartScreenshotPath,
      startImage,
      started,
      result,
      downloadedResult,
      downloadedResultError,
      playback,
      resultScreenshotPath,
    },
    canonicalScreenshotPath: canonicalStartScreenshotPath,
  };
};
