/* eslint-disable @typescript-eslint/no-var-requires */
import * as path from 'path';
import { PathManager } from './path-manager';

let initialized = false;

function tryResolveReflectMetadata(searchPath: string): boolean {
  try {
    const resolved = require.resolve('reflect-metadata', { paths: [searchPath] });
    require(resolved);
    return true;
  } catch {
    return false;
  }
}

export function ensureReflectMetadata(): void {
  if (initialized) {
    return;
  }
  initialized = true;

  try {
    require('reflect-metadata');
    return;
  } catch (primaryError) {
    const candidateDirs = new Set<string>();
    const appPath = PathManager.getAppInstallationPath();
    candidateDirs.add(path.join(appPath, 'node_modules'));
    candidateDirs.add(path.join(process.cwd(), 'node_modules'));
    candidateDirs.add(path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules'));

    for (const candidate of candidateDirs) {
      if (tryResolveReflectMetadata(candidate)) {
        return;
      }
    }

    throw primaryError;
  }
}

ensureReflectMetadata();
