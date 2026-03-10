type CheckImagineResultStatus = (args: {
  windowId: string;
  imagineType: 'image' | 'video';
}) => Promise<Record<string, unknown>>;

export const runCheckResultAction = async (
  windowId: string,
  imagineType: 'image' | 'video',
  checkImagineResultStatus: CheckImagineResultStatus
) => {
  const result = await checkImagineResultStatus({ windowId, imagineType });
  return {
    action: 'check_result',
    imagineType,
    ...result,
  };
};
