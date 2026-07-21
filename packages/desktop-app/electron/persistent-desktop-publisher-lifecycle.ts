export type PersistentDesktopPublisherRelease = {
  appPath: string;
  fingerprint: string;
};

export type PersistentDesktopPublisherOrchestration = {
  agentId: string;
  deviceId: string;
  displayId?: number | null;
  streamId: string;
  streamType: 'desktop' | 'app' | 'browser';
  sessionId: string;
  workspaceId: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  viewerSessionId?: string;
  forceRestart?: boolean;
};

export type PersistentDesktopPublisherProcess = {
  readonly pid?: number;
  isAlive(): boolean;
  isReady?(): boolean;
  updateRelease(release: PersistentDesktopPublisherRelease): void | Promise<void>;
  orchestrate?(request: PersistentDesktopPublisherOrchestration): void | Promise<void>;
  suspend?(): void | Promise<void>;
  waitUntilReady(): Promise<void>;
  stop(): Promise<void>;
};

export type PersistentDesktopPublisherProcessFactory = (
  release: PersistentDesktopPublisherRelease
) => PersistentDesktopPublisherProcess | Promise<PersistentDesktopPublisherProcess>;

const DEFAULT_PUBLISHER_READY_TIMEOUT_MS = 45_000;

const waitWithTimeout = async (promise: Promise<void>, timeoutMs: number): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`Persistent desktop publisher readiness timed out after ${timeoutMs}ms`)
            ),
          timeoutMs
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Owns the publisher independently from UI/API runtime generations. Replacements
 * overlap until the candidate is ready so an update cannot introduce a capture gap.
 */
export class PersistentDesktopPublisherLifecycle {
  private current: {
    release: PersistentDesktopPublisherRelease;
    process: PersistentDesktopPublisherProcess;
  } | null = null;
  private operationTail = Promise.resolve();
  private closing = false;
  private orchestration: PersistentDesktopPublisherOrchestration | null = null;
  private suspendedRelease: PersistentDesktopPublisherRelease | null = null;

  constructor(
    private readonly createProcess: PersistentDesktopPublisherProcessFactory,
    private readonly readyTimeoutMs = DEFAULT_PUBLISHER_READY_TIMEOUT_MS
  ) {}

  private async waitUntilReady(process: PersistentDesktopPublisherProcess): Promise<void> {
    await waitWithTimeout(process.waitUntilReady(), this.readyTimeoutMs);
  }

  private async replaceCurrent(
    release: PersistentDesktopPublisherRelease,
    orchestration: PersistentDesktopPublisherOrchestration | null
  ): Promise<PersistentDesktopPublisherProcess> {
    const previous = this.current;
    const candidate = await this.createProcess(release);
    try {
      if (orchestration) await candidate.orchestrate?.(orchestration);
      await this.waitUntilReady(candidate);
    } catch (error) {
      await candidate.stop().catch(() => undefined);
      throw error;
    }
    this.current = { release, process: candidate };
    await previous?.process.stop().catch(() => undefined);
    return candidate;
  }

  reconcile(
    release: PersistentDesktopPublisherRelease
  ): Promise<PersistentDesktopPublisherProcess> {
    const operation = this.operationTail.then(async () => {
      if (this.closing) {
        throw new Error('Persistent desktop publisher lifecycle is closing');
      }
      const current = this.current;
      if (current?.process.isAlive() && current.release.fingerprint === release.fingerprint) {
        current.release = release;
        await current.process.updateRelease(release);
        if (this.suspendedRelease && this.orchestration) {
          await current.process.orchestrate?.(this.orchestration);
          await this.waitUntilReady(current.process);
        }
        this.suspendedRelease = null;
        return current.process;
      }

      const process = await this.replaceCurrent(release, this.orchestration);
      this.suspendedRelease = null;
      return process;
    });
    this.operationTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  orchestrate(request: PersistentDesktopPublisherOrchestration): Promise<void> {
    const operation = this.operationTail.then(async () => {
      if (this.closing) {
        throw new Error('Persistent desktop publisher lifecycle is closing');
      }
      this.orchestration = request;
      const current = this.current;
      if (!current) {
        throw new Error('Persistent desktop publisher process is unavailable');
      }
      if (!current.process.isAlive() || !current.process.orchestrate) {
        await this.replaceCurrent(current.release, request);
        return;
      }
      // A viewer only requests this after the public source index has no ready
      // publisher. Replace a publisher which still thinks it is ready; leave a
      // genuine in-flight bootstrap alone so parallel viewers cannot churn it.
      if (request.forceRestart === true && current.process.isReady?.() === true) {
        await this.replaceCurrent(current.release, request);
        return;
      }
      try {
        await current.process.orchestrate(request);
        await this.waitUntilReady(current.process);
      } catch {
        await this.replaceCurrent(current.release, request);
      }
    });
    this.operationTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  getStatus(): { fingerprint: string; pid?: number; alive: boolean; ready?: boolean } | null {
    if (!this.current) {
      return null;
    }
    return {
      fingerprint: this.current.release.fingerprint,
      pid: this.current.process.pid,
      alive: this.current.process.isAlive(),
      ready: this.current.process.isReady?.(),
    };
  }

  /**
   * Temporarily releases ScreenCaptureKit before a managed runtime promotion.
   * The orchestration and release are retained so a failed promotion can restore
   * the exact publisher that was active before the candidate capture gate.
   */
  suspend(): Promise<void> {
    const operation = this.operationTail.then(async () => {
      if (this.closing) {
        throw new Error('Persistent desktop publisher lifecycle is closing');
      }
      const current = this.current;
      if (!current) return;
      this.suspendedRelease = current.release;
      // Destroying the publisher window is the only acknowledgement-backed way to
      // guarantee that ScreenCaptureKit ownership has been released. The renderer
      // suspend message is asynchronous and can race candidate startup (or republish
      // when its booted status is observed), which made explicit handoffs flaky.
      this.current = null;
      await current.process.stop();
    });
    this.operationTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  resume(): Promise<void> {
    const operation = this.operationTail.then(async () => {
      if (this.closing) {
        throw new Error('Persistent desktop publisher lifecycle is closing');
      }
      if (!this.suspendedRelease) return;
      const release = this.suspendedRelease;
      if (this.current?.process.isAlive()) {
        if (this.orchestration) {
          await this.current.process.orchestrate?.(this.orchestration);
          await this.waitUntilReady(this.current.process);
        }
        this.suspendedRelease = null;
        return;
      }
      await this.replaceCurrent(release, this.orchestration);
      this.suspendedRelease = null;
    });
    this.operationTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.operationTail;
    const current = this.current;
    this.current = null;
    this.suspendedRelease = null;
    await current?.process.stop();
  }
}
