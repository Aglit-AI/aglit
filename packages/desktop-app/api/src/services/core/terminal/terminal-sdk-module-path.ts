import { existsSync } from 'fs';

/** Resolve a path that plain Node can load outside Electron's virtual asar filesystem. */
export const resolveTerminalSdkModulePath = (
  resolvedPath: string,
  fileExists: (filePath: string) => boolean = existsSync
): string => {
  const nodePath = resolvedPath.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  if (!fileExists(nodePath)) {
    throw new Error(`Chat SDK module is unavailable on disk: ${nodePath}`);
  }
  return nodePath;
};
