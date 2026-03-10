import type { NetflixToolOutput } from '../shared/action-tool-types';

type StopAlwaysPlay = () => Promise<NetflixToolOutput>;

export const runStopAlwaysPlayAction = async (stopAlwaysPlay: StopAlwaysPlay) => stopAlwaysPlay();
