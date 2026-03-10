import type { CrunchyrollToolOutput } from '../shared/action-tool-types';

type PlayOnTv = () => Promise<{ steps: string[]; deviceId?: string }>;

export const runPlayOnTvAction = async (
  playOnTv: PlayOnTv,
  query: string | undefined,
  action: string,
  episodeNumber: number,
  seasonNumber: number
): Promise<CrunchyrollToolOutput> => {
  const tvResult = await playOnTv();
  return {
    success: true,
    action,
    query,
    tvDeviceId: tvResult.deviceId,
    tvEpisodeNumber: episodeNumber,
    tvSeasonNumber: seasonNumber,
    steps: tvResult.steps,
  };
};
