type AddSubtitlesActionArgs = {
  addSubtitles: () => Promise<{ outputPath?: string; message?: string }>;
};

export const runAddSubtitlesAction = async ({
  addSubtitles,
}: AddSubtitlesActionArgs): Promise<Record<string, unknown>> => {
  const subtitles = await addSubtitles();
  return {
    outputPath: subtitles.outputPath,
    message: subtitles.message,
  };
};
