type StatusArgs = {
  repoPath: string;
  resolveGimpExecutable: () => string | undefined;
  resolvePluginPath: () => string;
  pluginExists: (pluginPath: string) => boolean;
  listMcpProviders: () => Promise<Array<Record<string, unknown>>>;
};

export const runStatusAction = async ({
  repoPath,
  resolveGimpExecutable,
  resolvePluginPath,
  pluginExists,
  listMcpProviders,
}: StatusArgs): Promise<Record<string, unknown>> => {
  const executablePath = resolveGimpExecutable();
  const pluginPath = resolvePluginPath();
  const providers = await listMcpProviders();
  const gimpProvider = providers.find(provider => {
    const id = String(provider.id || '').toLowerCase();
    const name = String(provider.name || '').toLowerCase();
    return id.includes('gimp') || name.includes('gimp');
  });

  return {
    installed: Boolean(executablePath),
    executablePath,
    pluginInstalled: pluginExists(pluginPath),
    pluginPath,
    providerId: gimpProvider?.id ? String(gimpProvider.id) : undefined,
    repoPath,
    message: executablePath ? 'GIMP status retrieved.' : 'GIMP is not installed yet.',
    details: { providerStatus: gimpProvider?.status },
  };
};
