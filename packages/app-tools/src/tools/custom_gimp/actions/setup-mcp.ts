type SetupMcpArgs = {
  repoPath: string;
  repoExists: (repoPath: string) => boolean;
  ensureGimpProvider: (repoPath: string) => Promise<string | undefined>;
};

export const runSetupMcpAction = async ({
  repoPath,
  repoExists,
  ensureGimpProvider,
}: SetupMcpArgs): Promise<Record<string, unknown>> => {
  if (!repoExists(repoPath)) {
    throw new Error(`gimp-mcp repo not found at ${repoPath}. Run action=install first.`);
  }

  const providerId = await ensureGimpProvider(repoPath);
  return {
    providerId,
    repoPath,
    message: providerId
      ? `Configured GIMP MCP provider (${providerId}).`
      : 'GIMP MCP provider setup attempted.',
  };
};
