import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as readline from 'readline';
import { PathManager } from '../../utils/path-manager';

export type VirtualDisplayInfo = {
  displayId: number;
  bounds: { x: number; y: number; width: number; height: number };
};

export class VirtualDisplayService {
  private helper: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<VirtualDisplayInfo | null> | null = null;
  private displayInfo: VirtualDisplayInfo | null = null;
  private disabled = false;

  get isAvailable(): boolean {
    return Boolean(this.displayInfo);
  }

  getDisplayInfo(): VirtualDisplayInfo | null {
    return this.displayInfo;
  }

  async ensureStarted(): Promise<VirtualDisplayInfo | null> {
    if (this.disabled) {
      return null;
    }
    if (this.displayInfo) {
      return this.displayInfo;
    }
    if (!this.readyPromise) {
      this.readyPromise = this.startHelper();
    }
    return this.readyPromise;
  }

  private async startHelper(): Promise<VirtualDisplayInfo | null> {
    if (process.platform !== 'darwin') {
      this.disabled = true;
      return null;
    }

    let helperPath: string | null = null;
    try {
      const candidates = PathManager.getVirtualDisplayHelperCandidates();
      helperPath = candidates.find(candidate => candidate) ?? null;
    } catch (error) {
      console.warn('[VirtualDisplayService] Unable to resolve helper path:', error);
      this.disabled = true;
      return null;
    }

    if (!helperPath) {
      console.warn('[VirtualDisplayService] Helper path missing; virtual display disabled.');
      this.disabled = true;
      return null;
    }
    if (!fs.existsSync(helperPath)) {
      console.warn(`[VirtualDisplayService] Helper binary not found at ${helperPath}`);
      this.disabled = true;
      return null;
    }

    try {
      const env = {
        ...process.env,
        ...PathManager.createEnvironmentWithPath(),
      };
      console.log(`[VirtualDisplayService] Starting helper: ${helperPath}`);
      this.helper = spawn(helperPath, [], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      console.warn('[VirtualDisplayService] Failed to spawn helper:', error);
      this.disabled = true;
      return null;
    }

    const helper = this.helper;
    const rl = readline.createInterface({ input: helper.stdout });

    const ready = await new Promise<VirtualDisplayInfo | null>(resolve => {
      const timeout = setTimeout(() => {
        console.warn('[VirtualDisplayService] Helper did not respond in time.');
        resolve(null);
      }, 8000);

      const finalize = (info: VirtualDisplayInfo | null) => {
        clearTimeout(timeout);
        resolve(info);
      };

      rl.on('line', line => {
        const trimmed = line.trim();
        if (!trimmed) {
          return;
        }
        try {
          const payload = JSON.parse(trimmed);
          if (payload.type === 'ready') {
            const displayId = Number(payload.displayId);
            const width = Number(payload.width);
            const height = Number(payload.height);
            const x = Number(payload.x);
            const y = Number(payload.y);
            if (
              Number.isFinite(displayId) &&
              Number.isFinite(width) &&
              Number.isFinite(height) &&
              Number.isFinite(x) &&
              Number.isFinite(y)
            ) {
              const info: VirtualDisplayInfo = {
                displayId,
                bounds: {
                  x,
                  y,
                  width,
                  height,
                },
              };
              this.displayInfo = info;
              console.log(
                `[VirtualDisplayService] Ready: displayId=${info.displayId} bounds=${info.bounds.x},${info.bounds.y} ${info.bounds.width}x${info.bounds.height}`
              );
              finalize(info);
              return;
            }
          }
          if (payload.type === 'error') {
            console.warn('[VirtualDisplayService] Helper error:', payload.message ?? payload);
            this.disabled = true;
            finalize(null);
          }
        } catch (error) {
          console.warn('[VirtualDisplayService] Failed to parse helper output:', error);
        }
      });

      helper.once('exit', code => {
        if (!this.displayInfo) {
          console.warn(`[VirtualDisplayService] Helper exited before ready (code ${code ?? 'unknown'}).`);
          this.disabled = true;
          finalize(null);
        }
      });
    });

    if (!ready) {
      this.disabled = true;
    }

    helper.on('exit', () => {
      this.displayInfo = null;
      this.helper = null;
    });

    helper.stderr.on('data', chunk => {
      const message = chunk.toString('utf8').trim();
      if (message) {
        console.warn(`[VirtualDisplayService] ${message}`);
      }
    });

    return ready;
  }

  async shutdown(): Promise<void> {
    if (!this.helper || !this.helper.stdin || this.helper.killed) {
      return;
    }
    try {
      this.helper.stdin.write(JSON.stringify({ type: 'shutdown' }) + '\n');
    } catch {
      // Ignore shutdown errors
    }
  }
}
