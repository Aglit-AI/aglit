type CheckResponseStatus = (
  windowId: string
) => Promise<{
  loading: boolean;
  response?: string;
  images?: string[];
  videos?: string[];
  audio?: string[];
  error?: string;
}>;

type CheckAttachmentStatus = (windowId: string) => Promise<Record<string, unknown>>;

export const runCheckResultAction = async (
  windowId: string,
  deps: {
    checkResponseStatus: CheckResponseStatus;
    checkAttachmentStatus: CheckAttachmentStatus;
  }
) => {
  const [responseStatus, attachmentStatus] = await Promise.all([
    deps.checkResponseStatus(windowId),
    deps.checkAttachmentStatus(windowId),
  ]);
  return {
    action: 'check_result',
    ...responseStatus,
    attachmentStatus,
    ready: !responseStatus.loading &&
      Boolean(
        responseStatus.response ||
          responseStatus.images?.length ||
          responseStatus.videos?.length ||
          responseStatus.audio?.length
      ),
    inProgress: responseStatus.loading,
  };
};
