type RunLaunch = () => Promise<unknown>;

export const runLaunchAction = async (runLaunch: RunLaunch) => runLaunch();
