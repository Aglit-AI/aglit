type AttachImage = (windowId: string, imagePath: string) => Promise<Record<string, unknown>>;
type CheckAttachmentStatus = (windowId: string) => Promise<Record<string, unknown>>;

export const runUploadImageAction = async (
  windowId: string,
  imagePath: string | undefined,
  deps: {
    attachImage: AttachImage;
    sleep: (ms: number) => Promise<void>;
    checkAttachmentStatus: CheckAttachmentStatus;
  }
) => {
  if (!imagePath) {
    throw new Error('imagePath is required for upload_image action.');
  }
  const attachResult = await deps.attachImage(windowId, imagePath);
  await deps.sleep(500);
  const attachmentStatus = await deps.checkAttachmentStatus(windowId);
  return {
    action: 'upload_image',
    ...attachResult,
    attachmentStatus,
  };
};
