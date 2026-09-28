type AddAudioActionArgs = {
  addAudio: () => Promise<{ outputPath?: string; message?: string; warnings?: string[] }>;
};

export const runAddAudioAction = async ({
  addAudio,
}: AddAudioActionArgs): Promise<Record<string, unknown>> => {
  const audio = await addAudio();
  return {
    outputPath: audio.outputPath,
    message: audio.message,
    warnings: audio.warnings,
  };
};
