import * as path from 'node:path';

type RunUploadImageDeps = {
  ensureImagesMode: (windowId: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  ensureFileInputVisible: (windowId: string) => Promise<unknown>;
  clearComposerAttachments: (windowId: string) => Promise<{ removed: number }>;
  getComposerState: (windowId: string) => Promise<{ attachmentCount: number }>;
  uploadFile: (windowId: string, filePath: string, selector: string | null) => Promise<unknown>;
  uploadSelectionLooksValid: (result: Record<string, unknown>, expectedFileName: string) => boolean;
  waitForUploadQueue: (
    windowId: string,
    baselineAttachmentCount: number,
    timeoutMs: number
  ) => Promise<{
    ok: boolean;
    duplicateUploadWarning?: boolean;
    baselineAttachmentCount?: number;
    finalAttachmentCount?: number;
    sawPendingUpload?: boolean;
  }>;
};

export const runUploadImageAction = async (
  windowId: string,
  imageFilePath: string | undefined,
  deps: RunUploadImageDeps
) => {
  if (!imageFilePath) {
    throw new Error(
      'imageFilePath (or imagePath/referenceImagePaths) is required for attach_file.'
    );
  }

  await deps.ensureImagesMode(windowId);
  await deps.sleep(750);
  const imageUi = await deps.ensureFileInputVisible(windowId);
  const uploadSelector =
    imageUi && typeof imageUi === 'object' && typeof (imageUi as any).selector === 'string'
      ? ((imageUi as any).selector as string)
      : null;
  const clearedAttachments = await deps.clearComposerAttachments(windowId);
  if (clearedAttachments.removed > 0) {
    await deps.sleep(350);
  }

  const baseline = await deps.getComposerState(windowId);
  const uploadResult = await deps.uploadFile(windowId, imageFilePath, uploadSelector);
  const uploadSelectionVerified = deps.uploadSelectionLooksValid(
    uploadResult as Record<string, unknown>,
    path.basename(imageFilePath)
  );
  const uploadQueue = await deps.waitForUploadQueue(windowId, baseline.attachmentCount, 25000);

  if (!uploadQueue.ok && uploadQueue.duplicateUploadWarning) {
    throw new Error(
      'ChatGPT rejected the uploaded image as a duplicate (for example: "Try uploading something new.").'
    );
  }
  if (!uploadQueue.ok && !uploadSelectionVerified) {
    throw new Error(
      `ChatGPT did not queue the uploaded image (baseline=${uploadQueue.baselineAttachmentCount}, final=${uploadQueue.finalAttachmentCount}, pending=${uploadQueue.sawPendingUpload}).`
    );
  }

  return {
    action: 'attach_file',
    imageUi,
    clearedAttachments,
    uploadResult: JSON.stringify(uploadResult),
    uploadQueue: {
      ...uploadQueue,
      acceptedViaFileSelection: uploadSelectionVerified && !uploadQueue.ok,
    },
  };
};
