type DownloadAssetActionArgs = {
  downloadAsset: () => Promise<string>;
};

export const runDownloadAssetAction = async ({
  downloadAsset,
}: DownloadAssetActionArgs): Promise<Record<string, unknown>> => {
  const downloadPath = await downloadAsset();
  return {
    outputPath: downloadPath,
    downloadPath,
    message: `Downloaded asset to ${downloadPath}`,
  };
};
