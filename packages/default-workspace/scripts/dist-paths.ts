import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function isDevelopmentMode(): boolean {
  return (process.env.AGLIT_ENV || process.env.NODE_ENV || '').toLowerCase() === 'development';
}

export function resolveDistDirName(): 'dist' | 'dist-dev' {
  return isDevelopmentMode() ? 'dist-dev' : 'dist';
}

export function resolvePackageRoot(): string {
  return path.resolve(__dirname, '..');
}

export function resolveBuildDistRoot(): string {
  return path.join(resolvePackageRoot(), resolveDistDirName());
}

export function resolveDeployDistDirName(): 'dist-deploy' | 'dist-dev-deploy' {
  return isDevelopmentMode() ? 'dist-dev-deploy' : 'dist-deploy';
}

export function resolveDeployDistRoot(): string {
  return path.join(resolvePackageRoot(), resolveDeployDistDirName());
}
