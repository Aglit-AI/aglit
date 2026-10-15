type CheckInstallActionArgs = {
  installed: boolean;
  ffmpegPath?: string;
  ffprobePath?: string;
};

export const runCheckInstallAction = async ({
  installed,
  ffmpegPath,
  ffprobePath,
}: CheckInstallActionArgs): Promise<Record<string, unknown>> => {
  const warnings: string[] = [];
  if (!ffmpegPath) {
    warnings.push(
      'FFmpeg not found. stitch_clips/add_audio/add_subtitles/simple_edit require FFmpeg.'
    );
  }
  if (!ffprobePath) {
    warnings.push('FFprobe not found. Some media probing and fallback logic will be limited.');
  }

  return {
    message: installed
      ? 'Kdenlive detected.'
      : 'Kdenlive not found. Install Kdenlive or set kdenlivePath/KDENLIVE_PATH.',
    warnings,
  };
};
