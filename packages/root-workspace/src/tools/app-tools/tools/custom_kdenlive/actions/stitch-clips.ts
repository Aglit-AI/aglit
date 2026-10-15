type StitchClipsActionArgs = {
  stitchClips: () => Promise<{ outputPath?: string; message?: string; warnings?: string[] }>;
};

export const runStitchClipsAction = async ({
  stitchClips,
}: StitchClipsActionArgs): Promise<Record<string, unknown>> => {
  const stitched = await stitchClips();
  return {
    outputPath: stitched.outputPath,
    message: stitched.message,
    warnings: stitched.warnings,
  };
};
