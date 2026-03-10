import type { NetflixToolOutput } from '../shared/action-tool-types';

type StartAlwaysPlay = () => Promise<NetflixToolOutput>;

export const runAlwaysPlayAction = async (startAlwaysPlay: StartAlwaysPlay) => startAlwaysPlay();
