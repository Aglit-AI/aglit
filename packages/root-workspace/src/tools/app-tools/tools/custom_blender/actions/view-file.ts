type ViewFileActionArgs = {
  viewFile: () => Promise<{ filePath?: string; fileView?: unknown }>;
};

export const runViewFileAction = async ({
  viewFile,
}: ViewFileActionArgs): Promise<Record<string, unknown>> => {
  const result = await viewFile();
  return { filePath: result.filePath, fileView: result.fileView };
};
