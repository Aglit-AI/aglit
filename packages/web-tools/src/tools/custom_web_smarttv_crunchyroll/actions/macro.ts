type RunMacro = () => Promise<unknown>;

export const runMacroAction = async (runMacro: RunMacro) => runMacro();
