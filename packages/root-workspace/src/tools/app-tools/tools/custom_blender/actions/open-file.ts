type OpenFileActionArgs = {
  openFile: () => Promise<{ appId?: string; message?: string; filePath?: string }>;
};

export const runOpenFileAction = async ({
  openFile,
}: OpenFileActionArgs): Promise<Record<string, unknown>> => {
  const result = await openFile();
  return { appId: result.appId, filePath: result.filePath, message: result.message };
};
