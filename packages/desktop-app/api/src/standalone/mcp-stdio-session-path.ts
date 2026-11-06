import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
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
  employeeId: string;
  sessionId: string;
  explicitSessionPath?: string | null;
}): Promise<string> => {
  const canonicalPath = employeeStoragePath(options.userDataPath, options.employeeId, 'sessions', options.sessionId);
  const legacyPath = path.join(options.userDataPath, 'sessions', options.sessionId);
  const explicitSessionPath = options.explicitSessionPath?.trim();
  if (explicitSessionPath) {
    // Provider workspaces may still live under the legacy global session tree. Tool/timeline
    // persistence belongs to the agent-scoped chat whenever that chat already exists; otherwise
    // live tool cards are emitted from one tree and disappear when the UI hydrates the other.
    if (
      path.resolve(explicitSessionPath) === path.resolve(legacyPath) &&
      (await isDirectory(canonicalPath))
    ) {
      return canonicalPath;
    }
    await fs.promises.mkdir(explicitSessionPath, { recursive: true });
    return explicitSessionPath;
  }

  if (await isDirectory(canonicalPath)) {
    return canonicalPath;
  }

  if (await isDirectory(legacyPath)) {
    return legacyPath;
  }

  await fs.promises.mkdir(canonicalPath, { recursive: true });
  return canonicalPath;
};
