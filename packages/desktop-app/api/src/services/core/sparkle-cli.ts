import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { PathManager } from '../../utils/path-manager';

export type SparkleCliExitStatus =
  | 'update-available'
  | 'major-upgrade'
  | 'interaction-required'
  | 'permission-required'
  | 'permission-denied'
  | 'cancelled'
  | 'no-update'
  | 'error';

export interface SparkleCliResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  status: SparkleCliExitStatus;
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

export class SparkleCli {
  private cachedPath: string | null = null;

  resolvePath(): string | null {
    if (this.cachedPath && fs.existsSync(this.cachedPath)) {
      return this.cachedPath;
    }

    const override = process.env.AGLIT_SPARKLE_CLI_PATH;
    if (override && fs.existsSync(override)) {
      this.cachedPath = override;
      return override;
    }

    const candidates: string[] = [];
    const installPath = PathManager.getAppInstallationPath();

    // In dev, installPath points at the desktop-app package root.
    // In production, installPath points at the app bundle Resources directory.
    candidates.push(
      path.join(installPath, 'sparkle-cli', 'sparkle.app', 'Contents', 'MacOS', 'sparkle')
    );
    candidates.push(
      path.join(
        installPath,
        'resources',
        'sparkle-cli',
        'sparkle.app',
        'Contents',
        'MacOS',
        'sparkle'
      )
    );

    if (process.resourcesPath) {
      candidates.push(
        path.join(
          process.resourcesPath,
          'sparkle-cli',
          'sparkle.app',
          'Contents',
          'MacOS',
          'sparkle'
        )
      );
      candidates.push(
        path.join(process.resourcesPath, 'sparkle.app', 'Contents', 'MacOS', 'sparkle')
      );
    }

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        this.cachedPath = candidate;
        return candidate;
      }
    }

    return null;
  }

  isAvailable(): boolean {
    const resolved = this.resolvePath();
    if (!resolved) return false;
    try {
      fs.accessSync(resolved, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  async run(args: string[], timeoutMs = DEFAULT_TIMEOUT_MS): Promise<SparkleCliResult> {
    const executable = this.resolvePath();
    if (!executable) {
      return {
        code: null,
        signal: null,
        stdout: '',
        stderr: 'Sparkle CLI not found',
        status: 'error',
      };
    }

    return new Promise((resolve, reject) => {
      const child = spawn(executable, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';

      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`sparkle-cli timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timeout.unref?.();

      child.stdout?.on('data', chunk => {
        stdout += chunk.toString();
      });
      child.stderr?.on('data', chunk => {
        stderr += chunk.toString();
      });

      child.on('error', error => {
        clearTimeout(timeout);
        reject(error);
      });

      child.on('close', (code, signal) => {
        clearTimeout(timeout);
        resolve({
          code,
          signal,
          stdout,
          stderr,
          status: this.mapExitStatus(code),
        });
      });
    });
  }

  private mapExitStatus(code: number | null): SparkleCliExitStatus {
    if (code === 0) return 'update-available';
    if (code === 2) return 'major-upgrade';
    if (code === 3) return 'interaction-required';
    // Sparkle CLI (current bundled build) returns 4 when no updates are available.
    if (code === 4) return 'no-update';
    if (code === 5) return 'cancelled';
    if (code === 6) return 'permission-required';
    if (code === 8) return 'permission-denied';
    if (code === null || Number.isNaN(code)) return 'error';
    if (code === 1) return 'no-update';
    return 'error';
  }
}
