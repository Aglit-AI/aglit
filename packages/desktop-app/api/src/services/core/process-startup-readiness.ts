import { execFile } from 'node:child_process';

export type ProcessStartupReadiness = {
  state: 'ready' | 'unavailable';
  checkedAt: number;
  durationMs: number;
  errorCode?: string;
};

/** A live HTTP server can still be unable to fork any tool or provider process. */
export const probeProcessStartup = (): Promise<void> =>
  new Promise((resolve, reject) => {
    const command =
      process.platform === 'win32'
        ? `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\cmd.exe`
        : '/usr/bin/true';
    const args = process.platform === 'win32' ? ['/d', '/c', 'exit', '0'] : [];
    execFile(command, args, { timeout: 1500, killSignal: 'SIGKILL', windowsHide: true }, error => {
      if (error) reject(error);
      else resolve();
    });
  });

/** Coalesce callers and cache briefly: health polling must not become process pressure. */
export class ProcessStartupReadinessProbe {
  private lastResult: ProcessStartupReadiness | undefined;
  private pending: Promise<ProcessStartupReadiness> | undefined;

  constructor(
    private readonly run: () => Promise<void> = probeProcessStartup,
    private readonly clock: () => number = Date.now,
    private readonly cacheMs = 10_000
  ) {}

  check(): Promise<ProcessStartupReadiness> {
    if (this.pending) return this.pending;
    if (this.lastResult && this.clock() - this.lastResult.checkedAt < this.cacheMs) {
      return Promise.resolve(this.lastResult);
    }
    const startedAt = this.clock();
    const pending = Promise.resolve()
      .then(() => this.run())
      .then(
        (): ProcessStartupReadiness => ({
          state: 'ready',
          checkedAt: this.clock(),
          durationMs: Math.max(0, this.clock() - startedAt),
        }),
        (error: unknown): ProcessStartupReadiness => {
          const code = (error as { code?: unknown; killed?: unknown } | null)?.code;
          return {
            state: 'unavailable',
            checkedAt: this.clock(),
            durationMs: Math.max(0, this.clock() - startedAt),
            errorCode:
              typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)
                ? code
                : (error as { killed?: unknown } | null)?.killed
                  ? 'TIMEOUT'
                  : 'PROCESS_START_FAILED',
          };
        }
      )
      .then(result => {
        this.lastResult = result;
        return result;
      })
      .finally(() => {
        if (this.pending === pending) this.pending = undefined;
      });
    this.pending = pending;
    return pending;
  }
}

const probe = new ProcessStartupReadinessProbe();
export const getProcessStartupReadiness = (): Promise<ProcessStartupReadiness> => probe.check();

/** Unknown readiness is not enough to approve a replacement generation. */
export const isRuntimeExecutionReady = (
  health:
    | {
        mainOk?: boolean;
        remoteOk?: boolean;
        processStartup?: ProcessStartupReadiness;
      }
    | null
    | undefined
): boolean =>
  health?.mainOk === true && health.remoteOk === true && health.processStartup?.state === 'ready';
