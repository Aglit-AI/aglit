type InstallMcpPluginActionArgs<Input> = {
  input: Input;
  installMcpPlugin: (input: Input) => Promise<{ pluginInstalled: boolean; pluginPath?: string }>;
  nextSteps: () => string[];
};

export const runInstallMcpPluginAction = async <Input>({
  input,
  installMcpPlugin,
  nextSteps,
}: InstallMcpPluginActionArgs<Input>): Promise<Record<string, unknown>> => {
  const plugin = await installMcpPlugin(input);
  return {
    pluginInstalled: plugin.pluginInstalled,
    pluginPath: plugin.pluginPath,
    message: 'MuseScore MCP plugin installed.',
    nextSteps: nextSteps(),
  };
};
