type RunPlay = () => Promise<unknown>;

export const runPlayAction = async (runPlay: RunPlay) => runPlay();
