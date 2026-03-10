type PrepareStartImage = (args: {
  windowId: string;
  startImageUrl?: string;
  startImageFilePath?: string;
}) => Promise<{ filePath: string } | null>;

type UploadStartImage = (args: {
  windowId: string;
  filePath: string;
}) => Promise<Record<string, unknown>>;

export const runUploadImageAction = async (
  windowId: string,
  input: {
    startImageUrl?: string;
    startImageFilePath?: string;
  },
  deps: {
    prepareStartImage: PrepareStartImage;
    uploadStartImage: UploadStartImage;
    waitForImagineComposerReady: (windowId: string, timeoutMs?: number) => Promise<unknown>;
  }
) => {
  const startImage = await deps.prepareStartImage({
    windowId,
    startImageUrl: input.startImageUrl,
    startImageFilePath: input.startImageFilePath,
  });
  if (!startImage) {
    throw new Error('startImageUrl or startImageFilePath is required for upload_image action.');
  }
  const upload = await deps.uploadStartImage({
    windowId,
    filePath: startImage.filePath,
  });
  await deps.waitForImagineComposerReady(windowId, 3000);
  return {
    action: 'upload_image',
    startImage,
    upload,
  };
};
