type InstallArgs = {
  rawInput: Record<string, unknown>;
  repoPath: string;
  repoUrl: string;
  resolveGimpExecutable: () => string | undefined;
  installGimpBinary: () => { installed: boolean; attempts: string[] };
  ensureRepo: (
    repoPath: string,
    repoUrl: string
  ) => {
    cloned: boolean;
    updated: boolean;
  };
  installRepoDeps: (repoPath: string) => string;
  installPlugin: (repoPath: string) => string;
  ensureGimpProvider: (repoPath: string) => Promise<string | undefined>;
  parseBoolean: (value: unknown) => boolean | undefined;
};

export const runInstallAction = async ({
  rawInput,
  repoPath,
  repoUrl,
  resolveGimpExecutable,
  installGimpBinary,
  ensureRepo,
  installRepoDeps,
  installPlugin,
  ensureGimpProvider,
  parseBoolean,
}: InstallArgs): Promise<Record<string, unknown>> => {
  const installGimp = parseBoolean(rawInput.installGimp) ?? true;
  const installMcpBundle = parseBoolean(rawInput.installMcpBundle) ?? true;
  const setupMcp = parseBoolean(rawInput.setupMcp) ?? true;
  const attempts: string[] = [];
  let installed = Boolean(resolveGimpExecutable());

  if (installGimp) {
    const result = installGimpBinary();
    attempts.push(...result.attempts);
    installed = result.installed;
  }

  const output: Record<string, unknown> = { installed, executablePath: resolveGimpExecutable() };
  if (installMcpBundle) {
    const repo = ensureRepo(repoPath, repoUrl);
    const dependencyInstall = installRepoDeps(repoPath);
    const pluginPath = installPlugin(repoPath);
    output.repoPath = repoPath;
    output.pluginInstalled = true;
    output.pluginPath = pluginPath;
    output.details = { cloned: repo.cloned, updated: repo.updated, dependencyInstall };
  }
  if (setupMcp) output.providerId = await ensureGimpProvider(repoPath);
  output.attempts = attempts;
  output.message = installed
    ? 'GIMP and MCP integration installed.'
    : 'MCP bundle installed, but GIMP binary install did not complete automatically.';
  return output;
};
