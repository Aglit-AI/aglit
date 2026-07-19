import * as fs from 'fs';
import * as path from 'path';

const isDirectory = async (candidate: string): Promise<boolean> => {
  try {
    return (await fs.promises.stat(candidate)).isDirectory();
  } catch {
    return false;
  }
};

export const resolveMcpStdioSessionPath = async (options: {
  userDataPath: string;
  agentId: string;
  sessionId: string;
  explicitSessionPath?: string | null;
}): Promise<string> => {
  const explicitSessionPath = options.explicitSessionPath?.trim();
  if (explicitSessionPath) {
    await fs.promises.mkdir(explicitSessionPath, { recursive: true });
    return explicitSessionPath;
  }

  const canonicalPath = path.join(
    options.userDataPath,
    'agents',
    options.agentId,
    'sessions',
    options.sessionId
  );
  if (await isDirectory(canonicalPath)) {
    return canonicalPath;
  }

  const legacyPath = path.join(options.userDataPath, 'sessions', options.sessionId);
  if (await isDirectory(legacyPath)) {
    return legacyPath;
  }

  await fs.promises.mkdir(canonicalPath, { recursive: true });
  return canonicalPath;
};
