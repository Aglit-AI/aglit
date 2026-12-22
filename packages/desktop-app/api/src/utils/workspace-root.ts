import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from './path-manager';

export const isAppBundleExecutableDirectory = (directory: string): boolean => {
  const normalized = path.normalize(directory);
  const marker = `${path.sep}Contents${path.sep}MacOS`;
  return normalized.includes(`.app${marker}`) || normalized.endsWith(marker);
};

const isAglitWorkspaceRoot = (candidate: string): boolean => {
  const packageJsonPath = path.join(candidate, 'package.json');
  if (!fs.existsSync(path.join(candidate, 'packages')) || !fs.existsSync(packageJsonPath)) {
    return false;
  }
  try {
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
      name?: string;
      workspaces?: unknown;
    };
    return (
      (packageJson.name === '@aglit-ai/desktop-app' &&
        fs.existsSync(path.join(candidate, 'packages', 'desktop-app')) &&
        fs.existsSync(path.join(candidate, 'pnpm-workspace.yaml'))) ||
      (packageJson.name === 'aglit-ai-monorepo' && Boolean(packageJson.workspaces))
    );
  } catch {
    return false;
  }
};

export const resolveAglitWorkspaceRoot = (homeDirectory = os.homedir()): string | null => {
  const envWorkspaceRoot = process.env.AGLIT_WORKSPACE_ROOT?.trim();
  if (envWorkspaceRoot) {
    const resolvedEnvRoot = path.resolve(envWorkspaceRoot);
    if (fs.existsSync(resolvedEnvRoot) && !isAppBundleExecutableDirectory(resolvedEnvRoot)) {
      return resolvedEnvRoot;
    }
  }

  const detectedWorkspaceRoot = PathManager.findWorkspaceRoot();
  if (detectedWorkspaceRoot) {
    const resolvedDetectedRoot = path.resolve(detectedWorkspaceRoot);
    if (
      fs.existsSync(resolvedDetectedRoot) &&
      !isAppBundleExecutableDirectory(resolvedDetectedRoot)
    ) {
      return resolvedDetectedRoot;
    }
  }

  for (const projectsDirectory of ['Projects', 'Developer', 'Code', 'src']) {
    const baseDirectory = path.join(homeDirectory, projectsDirectory);
    if (!fs.existsSync(baseDirectory)) continue;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(baseDirectory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(baseDirectory, entry.name);
      if (isAglitWorkspaceRoot(candidate)) {
        return fs.realpathSync(candidate);
      }
    }
  }

  // An installed app starts in the filesystem root, which is never a workspace: chats
  // sent from the CLI then ran with project "/". Callers fall back to the default workspace.
  const cwd = path.resolve(process.cwd());
  return cwd !== path.parse(cwd).root && fs.existsSync(cwd) && !isAppBundleExecutableDirectory(cwd) ? cwd : null;
};

export const resolveProviderWorkingDirectory = (homeDirectory = os.homedir()): string => {
  const fallback = path.join(homeDirectory, '.aglit-ai', 'workspaces', 'default');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
};
